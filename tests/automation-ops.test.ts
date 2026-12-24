import { once } from 'node:events'
import { expect, test, vi } from 'vitest'
import type {
  Automation, AutomationRun, BotWriteResponse, BridgeDevice, Channel, Message, MessagePage,
  OpsLogEntry, OpsOverview, Provider, Webhook,
} from '@chiorim/shared'
import { nextCronTime, parseCronExpr } from '../apps/server/src/automation.js'
import { harness, socket, upstream } from './support.js'

function sseReply(res: import('node:http').ServerResponse, text: string) {
  res.setHeader('Content-Type', 'text/event-stream')
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`)
  res.write('data: [DONE]\n\n')
  res.end()
}

test('parses 5-field cron expressions and computes accurate next run timestamps', () => {
  const every5 = parseCronExpr('*/5 * * * *')
  expect(every5.min.has(0)).toBe(true)
  expect(every5.min.has(55)).toBe(true)
  expect(every5.min.has(3)).toBe(false)

  // Starting at 08:37 UTC -> daily 09:00 UTC must land on 09:00 same day (not skip to next day)
  const start = Date.UTC(2026, 5, 10, 8, 37, 15)
  const next = nextCronTime('0 9 * * *', start, 'UTC')
  expect(next).toBe(Date.UTC(2026, 5, 10, 9, 0, 0))

  // Invalid expressions throw
  expect(() => parseCronExpr('* * *')).toThrow()
  expect(() => parseCronExpr('99 * * * *')).toThrow()
})

test('runs cron & webhook regex automations and auto-completes assigned Board cards', async () => {
  const prompts: string[] = []
  const base = await upstream((req, res) => {
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      const payload = JSON.parse(raw) as { messages?: Array<{ role: string; content: string }> }
      const lastUser = [...(payload.messages ?? [])].reverse().find(m => m.role === 'user')?.content ?? ''
      prompts.push(lastUser)
      sseReply(res, 'Automated handling complete')
    })
  })

  const h = await harness()
  const admin = await h.person('ops_admin')
  const general = await h.general(admin.token)
  const provider = await h.api<Provider>('POST', '/api/providers', admin.token, {
    name: 'MockOps', type: 'openai_compat', base_url: base + '/v1', api_key: 'k', models: ['m1'],
  }, 201)
  const bot = await h.api<BotWriteResponse>('POST', '/api/bots', admin.token, {
    mode: 'provider', username: 'ops_bot', display_name: 'Ops Bot', provider_id: provider.id, model: 'm1',
  }, 201)

  // 1. Create Cron automation + trigger Run Now + inspect run history
  const cronAuto = await h.api<Automation>('POST', '/api/automations', admin.token, {
    name: 'Daily Health Check',
    kind: 'cron',
    channel_id: general.id,
    bot_id: bot.user_id,
    cron_expr: '0 9 * * *',
    timezone: 'Asia/Shanghai',
    prompt_template: 'Check system health now',
  }, 201)
  expect(cronAuto.next_run_at).toBeGreaterThan(Date.now())

  const runRes = await h.api<AutomationRun>('POST', `/api/automations/${cronAuto.id}/run`, admin.token)
  expect(runRes.status).toBe('ok')
  const history = await h.api<AutomationRun[]>('GET', `/api/automations/${cronAuto.id}/runs`, admin.token)
  expect(history).toHaveLength(1)

  await vi.waitFor(() => {
    expect(prompts.some(p => p.includes('Check system health now'))).toBe(true)
  })

  // 2. Webhook regex rule spawns Bot in a new Thread when alert matches
  const hook = await h.api<Webhook & { token: string; url: string }>('POST', `/api/channels/${general.id}/webhooks`, admin.token, {
    name: 'CI Alerts',
  }, 201)
  await h.api<Automation>('POST', '/api/automations', admin.token, {
    name: 'CI Failure Auto-Triage',
    kind: 'webhook_rule',
    channel_id: general.id,
    bot_id: bot.user_id,
    webhook_id: hook.id,
    match_regex: 'failed|critical',
    prompt_template: 'Triage alert from {{webhook}}: {{content}}',
    create_thread: true,
  }, 201)

  // Non-matching payload should not trigger rule
  await h.raw('POST', hook.url, undefined, { content: 'Build passed green' })
  // Matching payload should trigger rule in a Thread under the webhook message
  const alertRes = await h.raw('POST', hook.url, undefined, { content: 'Deploy failed on prod' })
  expect(alertRes.status).toBe(201)
  const alertMsg = await alertRes.json() as Message

  await vi.waitFor(async () => {
    const thread = await h.api<MessagePage>('GET', `/api/channels/${general.id}/messages?thread_root_id=${alertMsg.id}`, admin.token)
    expect(thread.messages.some(m => m.author_id === bot.user_id && m.status === 'done')).toBe(true)
  })
  expect(prompts.some(p => p.includes('Triage alert from CI Alerts: Deploy failed on prod'))).toBe(true)

  // 3. Board card assignment -> dispatches Bot in card Thread -> auto-marks card done on completion
  const board = await h.api<Channel>('POST', '/api/channels', admin.token, {
    type: 'board', name: 'tasks', topic: 'Auto tasks',
  }, 201)
  const card = await h.api<Message>('POST', `/api/channels/${board.id}/messages`, admin.token, {
    content: 'Fix flaky migration script',
  }, 201)
  expect(card.board_status).toBe('open')

  const assigned = await h.api<Message>('PATCH', `/api/messages/${card.id}`, admin.token, {
    assignee_bot_id: bot.user_id,
  })
  expect(assigned.assignee_bot_id).toBe(bot.user_id)

  await vi.waitFor(async () => {
    const page = await h.api<MessagePage>('GET', `/api/channels/${board.id}/messages`, admin.token)
    const updatedCard = page.messages.find(m => m.id === card.id)
    expect(updatedCard?.board_status).toBe('done')
    expect(updatedCard?.reply_count).toBeGreaterThanOrEqual(2)
  })

  // Cleanup automation
  await h.api('DELETE', `/api/automations/${cronAuto.id}`, admin.token)
})

test('reports Bridge telemetry metrics, ring-buffer logs, and exports online SQLite tar.gz backup (admin-only)', async () => {
  const h = await harness()
  const admin = await h.person('sys_admin')
  const code = await h.invite(admin.token)
  const member = await h.person('regular_user', code)

  const bridgeBot = await h.api<BotWriteResponse>('POST', '/api/bots', admin.token, {
    mode: 'bridge', username: 'fleet_node', display_name: 'Fleet Node', driver_hint: 'codex',
  }, 201)

  // Connect mock bridge & send hello + bridge.metrics
  const ws = socket(`${h.wsUrl}/ws/bridge`, { Authorization: `Bearer ${bridgeBot.bot_token}` })
  const welcome = await once(ws, 'message')
  expect(JSON.parse(welcome[0].toString()).type).toBe('bridge.welcome')
  ws.send(JSON.stringify({
    type: 'bridge.hello',
    hostname: 'mac-mini-01',
    driver: 'codex',
    cwd: '/tmp',
    allowed_roots: ['/tmp'],
    version: '0.7.0',
  }))
  ws.send(JSON.stringify({
    type: 'bridge.metrics',
    cpu_load: 1.42,
    mem_used_pct: 61.5,
    disk_free_mb: 51200,
    active_tasks: 2,
    uptime_s: 3600,
  }))

  // Admin Ops Overview should reflect live device + metrics
  await vi.waitFor(async () => {
    const overview = await h.api<OpsOverview>('GET', '/api/admin/ops/overview', admin.token)
    expect(overview.version).toBe('1.2.0')
    const dev = overview.devices.find(d => d.bot_id === bridgeBot.user_id)
    expect(dev?.online).toBe(true)
    expect(dev?.hostname).toBe('mac-mini-01')
    expect(dev?.metrics?.cpu_load).toBe(1.42)
    expect(dev?.metrics?.mem_used_pct).toBe(61.5)
    expect(dev?.metrics?.disk_free_mb).toBe(51200)
  })

  // Logs should record bridge connection
  const logs = await h.api<OpsLogEntry[]>('GET', '/api/admin/ops/logs?category=bridge', admin.token)
  expect(logs.some(entry => entry.category === 'bridge' && entry.message.includes('mac-mini-01'))).toBe(true)

  // Member inventory must never inherit the admin-only resource snapshot.
  const inventory = await h.api<BridgeDevice[]>('GET', '/api/bridges', member.token)
  const publicDevice = inventory.find(d => d.bot_id === bridgeBot.user_id)
  expect(publicDevice).toMatchObject({ online: true, hostname: 'mac-mini-01', driver: 'codex' })
  expect(publicDevice).not.toHaveProperty('metrics')
  expect(publicDevice).not.toHaveProperty('version')

  // Non-admin must be blocked from ops & backup
  await h.api('GET', '/api/admin/ops/overview', member.token, undefined, 403)
  await h.api('POST', '/api/admin/system/backup', member.token, undefined, 403)

  // Admin online backup returns a valid gzip tar archive (magic bytes 0x1f 0x8b)
  const backupRes = await h.raw('POST', '/api/admin/system/backup', admin.token)
  expect(backupRes.status).toBe(200)
  expect(backupRes.headers.get('content-type')).toContain('application/gzip')
  const buf = new Uint8Array(await backupRes.arrayBuffer())
  expect(buf.length).toBeGreaterThan(128)
  expect(buf[0]).toBe(0x1f)
  expect(buf[1]).toBe(0x8b)
})
