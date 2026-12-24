import { randomUUID } from 'node:crypto'
import { desc, eq } from 'drizzle-orm'
import { imBridgeCreateSchema, imBridgePatchSchema } from '@chiorim/shared'
import type { ImBridge, Message } from '@chiorim/shared'
import type { App, Services } from './app.js'
import { adminOnly } from './auth.js'
import { channels, imBridges, users } from './db.js'
import type { ImBridgeRow } from './db.js'
import { body, fail } from './errors.js'

type BridgeConfig = {
  bot_token?: string
  chat_id?: string
  webhook_url?: string
  verify_token?: string
}

export function createImBridgeService(services: Pick<Services, 'db' | 'chat' | 'engine' | 'secret' | 'opsLog' | 'permissions'>) {
  const { db, chat, engine, secret, opsLog, permissions } = services

  function canRelay(row: ImBridgeRow, incoming = false) {
    const creator = db.select({ admin: users.is_admin }).from(users).where(eq(users.id, row.created_by)).get()
    const channel = db.select().from(channels).where(eq(channels.id, row.channel_id)).get()
    if (!creator?.admin || !channel || channel.archived_at) return false
    const access = permissions.resolveChannelPermissions(row.created_by, channel)
    return access.has('view_channel') && (!incoming || access.has('send_messages'))
  }
  const tgOffsets = new Map<string, number>()
  let stopped = false

  function decodeConfig(row: ImBridgeRow): BridgeConfig {
    try { return JSON.parse(secret.decrypt(row.config_enc)) as BridgeConfig }
    catch { return {} }
  }

  function summarize(platform: ImBridgeRow['platform'], cfg: BridgeConfig): string {
    if (platform === 'telegram') {
      const tail = cfg.bot_token ? `***${cfg.bot_token.slice(-4)}` : '未设置 Token'
      return `Chat ${cfg.chat_id || '?'} · Bot ${tail}`
    }
    if (cfg.webhook_url) {
      try {
        const u = new URL(cfg.webhook_url)
        return u.host
      } catch { return 'Webhook 已配置' }
    }
    return '未配置 Webhook'
  }

  function toDto(row: ImBridgeRow): ImBridge {
    const ch = db.select({ name: channels.name }).from(channels).where(eq(channels.id, row.channel_id)).get()
    const cfg = decodeConfig(row)
    return {
      id: row.id,
      platform: row.platform,
      name: row.name,
      channel_id: row.channel_id,
      channel_name: ch?.name ?? row.channel_id,
      enabled: row.enabled,
      config_summary: summarize(row.platform, cfg),
      callback_path: cfg.verify_token ? `/api/im-bridges/${row.id}/inbound` : null,
      created_by: row.created_by,
      created_at: row.created_at,
    }
  }

  async function deliverOutbound(row: ImBridgeRow, text: string, authorName: string) {
    const cfg = decodeConfig(row)
    const clipped = text.slice(0, 3800)
    try {
      if (row.platform === 'telegram') {
        if (!cfg.bot_token || !cfg.chat_id) return
        const res = await fetch(`https://api.telegram.org/bot${cfg.bot_token}/sendMessage`, {
          method: 'POST', redirect: 'error',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: cfg.chat_id, text: `[${authorName}] ${clipped}` }),
          signal: AbortSignal.timeout(10_000),
        })
        if (!res.ok) opsLog.log('warn', 'bridge', `Telegram bridge "${row.name}" returned HTTP ${res.status}`)
      } else if (row.platform === 'feishu') {
        if (!cfg.webhook_url) return
        const res = await fetch(cfg.webhook_url, {
          method: 'POST', redirect: 'error',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ msg_type: 'text', content: { text: `[${authorName}] ${clipped}` } }),
          signal: AbortSignal.timeout(10_000),
        })
        if (!res.ok) opsLog.log('warn', 'bridge', `Feishu bridge "${row.name}" returned HTTP ${res.status}`)
      } else if (row.platform === 'discord') {
        if (!cfg.webhook_url) return
        const res = await fetch(cfg.webhook_url, {
          method: 'POST', redirect: 'error',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: authorName.slice(0, 80), content: clipped.slice(0, 1950) }),
          signal: AbortSignal.timeout(10_000),
        })
        if (!res.ok) opsLog.log('warn', 'bridge', `Discord bridge "${row.name}" returned HTTP ${res.status}`)
      }
    } catch {
      opsLog.log('warn', 'bridge', `IM Bridge "${row.name}" outbound delivery failed`)
    }
  }

  function onMessage(message: Message) {
    // Avoid infinite echo loops from bridged inbound messages
    if (message.webhook_name?.startsWith('[IM:')) return
    const rows = db.select().from(imBridges)
      .where(eq(imBridges.channel_id, message.channel_id))
      .all()
      .filter(r => r.enabled && canRelay(r))
    if (!rows.length) return
    const promptHint = message.blocks
      .filter(b => b.type === 'prompt' && !b.resolved_value)
      .map(b => b.type === 'prompt' ? `⚠️ ${b.title} (${b.options.map(o => o.label).join(' / ')})` : '')
      .join('\n')
    const bodyText = [message.content, promptHint].filter(Boolean).join('\n\n').trim()
    if (!bodyText) return
    const author = message.webhook_name ?? message.author.display_name
    for (const row of rows) void deliverOutbound(row, bodyText, author)
  }

  function acceptInbound(row: ImBridgeRow, content: string, senderLabel?: string) {
    const trimmed = content.trim()
    if (!trimmed || trimmed.length > 60_000 || stopped) return null
    // An asynchronous poll can finish after disable, deletion or credential rotation.
    const live = db.select().from(imBridges).where(eq(imBridges.id, row.id)).get()
    if (!live?.enabled || live.config_enc !== row.config_enc || !canRelay(live, true)) return null
    const msg = chat.insert({
      channel_id: row.channel_id,
      author_id: row.created_by,
      content: trimmed,
      webhook_name: `[IM:${row.platform}] ${senderLabel || row.name}`.slice(0, 80),
    })
    const created = chat.created(msg)
    engine.trigger(msg)
    opsLog.log('info', 'bridge', `Inbound message from ${row.platform} bridge "${row.name}"`)
    return created
  }

  async function pollTelegramOnce() {
    if (stopped || process.env.VITEST) return
    const rows = db.select().from(imBridges).where(eq(imBridges.platform, 'telegram')).all().filter(r => r.enabled)
    for (const row of rows) {
      if (!canRelay(row, true)) continue
      const cfg = decodeConfig(row)
      if (!cfg.bot_token || !cfg.chat_id) continue
      try {
        const offset = tgOffsets.get(row.id) ?? 0
        const res = await fetch(`https://api.telegram.org/bot${cfg.bot_token}/getUpdates?timeout=0&limit=10&offset=${offset}`, {
          signal: AbortSignal.timeout(8000), redirect: 'error',
        })
        if (!res.ok) continue
        const data = await res.json() as {
          ok?: boolean
          result?: Array<{ update_id: number; message?: { chat?: { id?: number | string }; text?: string; from?: { first_name?: string; username?: string } } }>
        }
        if (!data.ok || !Array.isArray(data.result)) continue
        for (const upd of data.result) {
          tgOffsets.set(row.id, Math.max(tgOffsets.get(row.id) ?? 0, upd.update_id + 1))
          const msg = upd.message
          if (!msg?.text || String(msg.chat?.id ?? '') !== String(cfg.chat_id)) continue
          const sender = msg.from?.first_name || msg.from?.username || 'Telegram'
          acceptInbound(row, msg.text, sender)
        }
      } catch { /* ignore transient poll errors */ }
    }
  }

  const pollTimer = setInterval(() => { void pollTelegramOnce() }, 5000)
  pollTimer.unref?.()

  function close() {
    stopped = true
    clearInterval(pollTimer)
  }

  return { toDto, decodeConfig, deliverOutbound, onMessage, acceptInbound, close }
}

export type ImBridgeService = ReturnType<typeof createImBridgeService>

export function registerImBridges(app: App, { db, chat, secret, imBridge }: Services) {
  app.get('/api/im-bridges', c => {
    adminOnly(c.get('user'))
    return c.json(db.select().from(imBridges).orderBy(desc(imBridges.created_at)).all().map(imBridge.toDto))
  })

  app.post('/api/im-bridges', async c => {
    const user = c.get('user')
    adminOnly(user)
    const input = await body(c, imBridgeCreateSchema)
    chat.access(input.channel_id, user.id)
    if (input.platform === 'telegram' && (!input.config.bot_token || !input.config.chat_id)) {
      fail(400, 'INVALID_BRIDGE', 'Telegram bridge requires bot_token and chat_id')
    }
    if ((input.platform === 'feishu' || input.platform === 'discord') && !input.config.webhook_url) {
      fail(400, 'INVALID_BRIDGE', `${input.platform} bridge requires webhook_url`)
    }
    const row = db.insert(imBridges).values({
      id: randomUUID(),
      platform: input.platform,
      name: input.name,
      channel_id: input.channel_id,
      config_enc: secret.encrypt(JSON.stringify(input.config)),
      enabled: input.enabled,
      created_by: user.id,
      created_at: Date.now(),
    }).returning().get()
    return c.json(imBridge.toDto(row), 201)
  })

  app.patch('/api/im-bridges/:id', async c => {
    adminOnly(c.get('user'))
    const existing = db.select().from(imBridges).where(eq(imBridges.id, c.req.param('id'))).get()
    if (!existing) fail(404, 'BRIDGE_NOT_FOUND', 'IM Bridge not found')
    const patch = await body(c, imBridgePatchSchema)
    const nextCfg = patch.config ? { ...imBridge.decodeConfig(existing), ...patch.config } : undefined
    const updated = db.update(imBridges).set({
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(nextCfg ? { config_enc: secret.encrypt(JSON.stringify(nextCfg)) } : {}),
    }).where(eq(imBridges.id, existing.id)).returning().get()
    return c.json(imBridge.toDto(updated))
  })

  app.delete('/api/im-bridges/:id', c => {
    adminOnly(c.get('user'))
    const deleted = db.delete(imBridges).where(eq(imBridges.id, c.req.param('id'))).run()
    if (!deleted.changes) fail(404, 'BRIDGE_NOT_FOUND', 'IM Bridge not found')
    return c.json({ ok: true as const })
  })

  app.post('/api/im-bridges/:id/test', async c => {
    adminOnly(c.get('user'))
    const row = db.select().from(imBridges).where(eq(imBridges.id, c.req.param('id'))).get()
    if (!row) fail(404, 'BRIDGE_NOT_FOUND', 'IM Bridge not found')
    await imBridge.deliverOutbound(row, 'ChlorIM 外部 IM 桥接连通性测试成功 ✅', 'ChlorIM')
    return c.json({ ok: true as const })
  })

  // Inbound callback endpoint (Feishu / Discord / Telegram webhook)
  app.post('/api/im-bridges/:id/inbound', async c => {
    const payload = await c.req.json().catch(() => null) as Record<string, unknown> | null
    if (!payload) fail(400, 'INVALID_PAYLOAD', 'Invalid JSON body')

    const row = db.select().from(imBridges).where(eq(imBridges.id, c.req.param('id'))).get()
    if (!row?.enabled) fail(404, 'BRIDGE_NOT_FOUND', 'IM Bridge not found or disabled')
    const cfg = imBridge.decodeConfig(row)
    const provided = c.req.header('X-Bridge-Token') || c.req.header('X-Telegram-Bot-Api-Secret-Token')
      || payload.token || (payload.header as Record<string, unknown> | undefined)?.token
    if (!cfg.verify_token || provided !== cfg.verify_token) fail(403, 'FORBIDDEN', 'Invalid bridge verification token')
    if (payload.type === 'url_verification' && typeof payload.challenge === 'string') {
      return c.json({ challenge: payload.challenge })
    }

    let text = ''
    let sender = ''
    if (typeof payload.content === 'string') {
      text = payload.content
      sender = typeof payload.author_name === 'string' ? payload.author_name : ''
    } else if (payload.message && typeof (payload.message as Record<string, unknown>).text === 'string') {
      const m = payload.message as Record<string, unknown>
      text = String(m.text)
      const from = m.from as Record<string, unknown> | undefined
      sender = String(from?.first_name || from?.username || '')
    } else if (payload.event && typeof payload.event === 'object') {
      const ev = payload.event as Record<string, unknown>
      const msg = ev.message as Record<string, unknown> | undefined
      if (typeof msg?.content === 'string') {
        try { text = String((JSON.parse(msg.content) as { text?: string }).text ?? msg.content) }
        catch { text = msg.content }
      }
      sender = 'Feishu'
    }

    if (!text.trim()) return c.json({ ok: true as const, ignored: true })
    const created = imBridge.acceptInbound(row, text, sender)
    if (!created) fail(403, 'BRIDGE_REJECTED', 'IM Bridge cannot post this message')
    return c.json({ ok: true as const, message_id: created.id }, 201)
  })
}
