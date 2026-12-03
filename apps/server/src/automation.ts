import { randomUUID } from 'node:crypto'
import { and, desc, eq, lte } from 'drizzle-orm'
import { automationCreateSchema, automationPatchSchema } from '@chiorim/shared'
import type { Automation, AutomationRun } from '@chiorim/shared'
import type { App, Services } from './app.js'
import { automationRuns, automations, bots, channels, users, webhooks } from './db.js'
import type { AutomationRow, MessageRow } from './db.js'
import { body, fail } from './errors.js'

type CronField = Set<number>
type ParsedCron = { min: CronField; hour: CronField; dom: CronField; mon: CronField; dow: CronField; domStar: boolean; dowStar: boolean }

function parseCronField(raw: string, min: number, max: number, normalizeSeven = false): CronField {
  const out = new Set<number>()
  for (const part of raw.split(',')) {
    const trimmed = part.trim()
    if (!trimmed) throw new Error('Empty cron field')
    const [rangePart, stepPart] = trimmed.split('/')
    const step = stepPart !== undefined ? Number(stepPart) : 1
    if (!Number.isInteger(step) || step < 1) throw new Error(`Invalid cron step: ${part}`)
    let start = min
    let end = max
    if (rangePart !== '*') {
      if (rangePart.includes('-')) {
        const [a, b] = rangePart.split('-').map(Number)
        if (!Number.isInteger(a) || !Number.isInteger(b) || a > b) throw new Error(`Invalid cron range: ${part}`)
        start = a
        end = b
      } else {
        const v = Number(rangePart)
        if (!Number.isInteger(v)) throw new Error(`Invalid cron value: ${part}`)
        start = v
        end = stepPart !== undefined ? max : v
      }
    }
    if (start < min || end > max) throw new Error(`Cron value out of range [${min}-${max}]: ${part}`)
    for (let n = start; n <= end; n += step) {
      out.add(normalizeSeven && n === 7 ? 0 : n)
    }
  }
  if (!out.size) throw new Error('Cron field matched no values')
  return out
}

export function parseCronExpr(expr: string): ParsedCron {
  const parts = expr.trim().split(/\s+/)
  if (parts.length !== 5) throw new Error('Cron expression must have 5 fields: min hour dom month dow')
  return {
    min: parseCronField(parts[0], 0, 59),
    hour: parseCronField(parts[1], 0, 23),
    dom: parseCronField(parts[2], 1, 31),
    mon: parseCronField(parts[3], 1, 12),
    dow: parseCronField(parts[4], 0, 7, true),
    domStar: parts[2] === '*',
    dowStar: parts[4] === '*',
  }
}

function tzParts(date: Date, timeZone: string) {
  let fmt: Intl.DateTimeFormat
  try {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', weekday: 'short', hourCycle: 'h23',
    })
  } catch {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', weekday: 'short', hourCycle: 'h23',
    })
  }
  const map = Object.fromEntries(fmt.formatToParts(date).map(p => [p.type, p.value]))
  const dowMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
  return {
    mon: Number(map.month),
    dom: Number(map.day),
    hour: Number(map.hour) % 24,
    min: Number(map.minute),
    dow: dowMap[map.weekday] ?? 0,
  }
}

export function nextCronTime(expr: string, fromMs = Date.now(), timeZone = 'Asia/Shanghai'): number {
  const parsed = parseCronExpr(expr)
  // Start at the next whole minute boundary
  let cursor = Math.floor(fromMs / 60_000) * 60_000 + 60_000
  const maxSteps = 60 * 24 * 366
  for (let i = 0; i < maxSteps; i++) {
    const p = tzParts(new Date(cursor), timeZone)
    if (!parsed.mon.has(p.mon)) { cursor += ((24 - p.hour) * 60 - p.min) * 60_000; continue }
    const dayOk = (parsed.domStar && parsed.dowStar)
      ? true
      : parsed.domStar ? parsed.dow.has(p.dow)
        : parsed.dowStar ? parsed.dom.has(p.dom)
          : (parsed.dom.has(p.dom) || parsed.dow.has(p.dow))
    if (!dayOk) { cursor += ((24 - p.hour) * 60 - p.min) * 60_000; continue }
    if (!parsed.hour.has(p.hour)) { cursor += (60 - p.min) * 60_000; continue }
    if (parsed.min.has(p.min)) return cursor
    cursor += 60_000
  }
  throw new Error('Could not compute next run time for cron expression')
}

export function createAutomationService(services: Pick<Services, 'db' | 'chat' | 'engine' | 'opsLog'>) {
  const { db, chat, engine, opsLog } = services

  function toDto(row: AutomationRow): Automation {
    const ch = db.select({ name: channels.name }).from(channels).where(eq(channels.id, row.channel_id)).get()
    const botUser = db.select({ username: users.username, display_name: users.display_name }).from(users).where(eq(users.id, row.bot_id)).get()
    return {
      ...row,
      channel_name: ch?.name ?? row.channel_id,
      bot_username: botUser?.username ?? 'bot',
      bot_display_name: botUser?.display_name ?? 'Bot',
    }
  }

  function fire(row: AutomationRow, triggerCtx?: { content?: string; webhookName?: string; threadRootId?: string | null }): AutomationRun {
    const now = Date.now()
    const runId = randomUUID()
    const botUser = db.select().from(users).where(eq(users.id, row.bot_id)).get()
    const actor = db.select().from(users).where(eq(users.id, row.created_by)).get()
    if (!botUser || botUser.disabled || !actor || actor.disabled) {
      const failed = db.insert(automationRuns).values({
        id: runId, automation_id: row.id, status: 'error', message_id: null,
        summary: 'Target Bot or creator account is disabled', started_at: now, finished_at: now,
      }).returning().get()
      opsLog.log('warn', 'automation', `Automation "${row.name}" skipped: Bot or owner disabled`)
      return failed
    }

    const rendered = row.prompt_template
      .replaceAll('{{content}}', triggerCtx?.content ?? '')
      .replaceAll('{{webhook}}', triggerCtx?.webhookName ?? '')
      .replaceAll('{{name}}', row.name)
      .trim()
    const prompt = rendered.includes(`@${botUser.username}`) ? rendered : `@${botUser.username} ${rendered}`

    try {
      const threadId = triggerCtx?.threadRootId ?? null
      const { row: msgRow } = chat.send(actor, row.channel_id, {
        content: prompt,
        thread_root_id: threadId,
      })
      engine.trigger(msgRow, new Set([botUser.id]))
      db.update(automations).set({ last_run_at: now }).where(eq(automations.id, row.id)).run()
      const rec = db.insert(automationRuns).values({
        id: runId, automation_id: row.id, status: 'ok', message_id: msgRow.id,
        summary: `Triggered @${botUser.username}`, started_at: now, finished_at: Date.now(),
      }).returning().get()
      opsLog.log('info', 'automation', `Automation "${row.name}" triggered @${botUser.username}`)
      return rec
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Automation dispatch failed'
      const failed = db.insert(automationRuns).values({
        id: runId, automation_id: row.id, status: 'error', message_id: null,
        summary: msg.slice(0, 500), started_at: now, finished_at: Date.now(),
      }).returning().get()
      opsLog.log('error', 'automation', `Automation "${row.name}" failed: ${msg}`)
      return failed
    }
  }

  function tick() {
    const now = Date.now()
    const due = db.select().from(automations)
      .where(and(eq(automations.kind, 'cron'), eq(automations.enabled, true), lte(automations.next_run_at, now)))
      .all()
    for (const row of due) {
      let next: number | null = null
      if (row.cron_expr) {
        try { next = nextCronTime(row.cron_expr, now, row.timezone) } catch { next = null }
      }
      db.update(automations).set({ next_run_at: next }).where(eq(automations.id, row.id)).run()
      fire(row)
    }
  }

  const timer = setInterval(tick, 30_000)
  timer.unref()

  function onWebhookMessage(webhookId: string, webhookName: string, message: MessageRow) {
    const rules = db.select().from(automations)
      .where(and(eq(automations.kind, 'webhook_rule'), eq(automations.enabled, true), eq(automations.webhook_id, webhookId)))
      .all()
    for (const rule of rules) {
      if (rule.match_regex) {
        try {
          if (!new RegExp(rule.match_regex, 'i').test(message.content)) continue
        } catch {
          continue
        }
      }
      fire(rule, {
        content: message.content,
        webhookName,
        threadRootId: rule.create_thread ? message.id : null,
      })
    }
  }

  function registerRoutes(app: App) {
    app.get('/api/automations', c => {
      const user = c.get('user')
      const visibleChannels = new Set(chat.visible(user.id).map(ch => ch.id))
      const rows = db.select().from(automations).orderBy(desc(automations.created_at)).all()
        .filter(row => user.is_admin || visibleChannels.has(row.channel_id))
      return c.json(rows.map(toDto))
    })

    app.post('/api/automations', async c => {
      const user = c.get('user')
      const input = await body(c, automationCreateSchema)
      chat.manageChannel(input.channel_id, user)
      const bot = db.select().from(bots).where(eq(bots.user_id, input.bot_id)).get()
      if (!bot) fail(400, 'BOT_NOT_FOUND', 'Target Bot not found')
      if (!chat.membership(input.channel_id, input.bot_id)) fail(400, 'BOT_NOT_IN_CHANNEL', 'Target Bot must be a member of the channel')

      let nextRunAt: number | null = null
      if (input.kind === 'cron') {
        if (!input.cron_expr?.trim()) fail(400, 'INVALID_CRON', 'A 5-field cron expression is required')
        try { nextRunAt = input.enabled ? nextCronTime(input.cron_expr, Date.now(), input.timezone) : null }
        catch (err) { fail(400, 'INVALID_CRON', err instanceof Error ? err.message : 'Invalid cron expression') }
      } else {
        if (!input.webhook_id) fail(400, 'INVALID_WEBHOOK', 'A webhook_id is required for webhook rules')
        const hook = db.select().from(webhooks).where(eq(webhooks.id, input.webhook_id)).get()
        if (!hook || hook.channel_id !== input.channel_id) fail(400, 'INVALID_WEBHOOK', 'Webhook does not belong to this channel')
        if (input.match_regex) {
          try { new RegExp(input.match_regex) }
          catch { fail(400, 'INVALID_REGEX', 'Invalid match_regex pattern') }
        }
      }

      const row = db.insert(automations).values({
        id: randomUUID(),
        name: input.name,
        kind: input.kind,
        enabled: input.enabled,
        channel_id: input.channel_id,
        bot_id: input.bot_id,
        cron_expr: input.kind === 'cron' ? input.cron_expr!.trim() : null,
        timezone: input.timezone,
        webhook_id: input.kind === 'webhook_rule' ? input.webhook_id! : null,
        match_regex: input.kind === 'webhook_rule' ? (input.match_regex?.trim() || null) : null,
        prompt_template: input.prompt_template,
        create_thread: input.create_thread,
        last_run_at: null,
        next_run_at: nextRunAt,
        created_by: user.id,
        created_at: Date.now(),
      }).returning().get()
      return c.json(toDto(row), 201)
    })

    app.patch('/api/automations/:id', async c => {
      const user = c.get('user')
      const patch = await body(c, automationPatchSchema)
      const current = db.select().from(automations).where(eq(automations.id, c.req.param('id'))).get()
      if (!current) fail(404, 'AUTOMATION_NOT_FOUND', 'Automation not found')
      chat.manageChannel(current.channel_id, user)
      if (patch.channel_id) chat.manageChannel(patch.channel_id, user)
      const nextEnabled = patch.enabled ?? current.enabled
      const nextCron = patch.cron_expr !== undefined ? (patch.cron_expr?.trim() || null) : current.cron_expr
      const nextTz = patch.timezone ?? current.timezone
      let nextRunAt = current.next_run_at
      if (current.kind === 'cron') {
        if (nextEnabled && nextCron) {
          try { nextRunAt = nextCronTime(nextCron, Date.now(), nextTz) }
          catch (err) { fail(400, 'INVALID_CRON', err instanceof Error ? err.message : 'Invalid cron expression') }
        } else {
          nextRunAt = null
        }
      }
      if (patch.match_regex) {
        try { new RegExp(patch.match_regex) }
        catch { fail(400, 'INVALID_REGEX', 'Invalid match_regex pattern') }
      }
      const updated = db.update(automations).set({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.channel_id !== undefined ? { channel_id: patch.channel_id } : {}),
        ...(patch.bot_id !== undefined ? { bot_id: patch.bot_id } : {}),
        ...(patch.cron_expr !== undefined ? { cron_expr: nextCron } : {}),
        ...(patch.timezone !== undefined ? { timezone: nextTz } : {}),
        ...(patch.webhook_id !== undefined ? { webhook_id: patch.webhook_id } : {}),
        ...(patch.match_regex !== undefined ? { match_regex: patch.match_regex?.trim() || null } : {}),
        ...(patch.prompt_template !== undefined ? { prompt_template: patch.prompt_template } : {}),
        ...(patch.create_thread !== undefined ? { create_thread: patch.create_thread } : {}),
        next_run_at: nextRunAt,
      }).where(eq(automations.id, current.id)).returning().get()
      return c.json(toDto(updated))
    })

    app.delete('/api/automations/:id', c => {
      const user = c.get('user')
      const current = db.select().from(automations).where(eq(automations.id, c.req.param('id'))).get()
      if (!current) fail(404, 'AUTOMATION_NOT_FOUND', 'Automation not found')
      chat.manageChannel(current.channel_id, user)
      db.delete(automations).where(eq(automations.id, current.id)).run()
      return c.json({ ok: true as const })
    })

    app.post('/api/automations/:id/run', c => {
      const user = c.get('user')
      const current = db.select().from(automations).where(eq(automations.id, c.req.param('id'))).get()
      if (!current) fail(404, 'AUTOMATION_NOT_FOUND', 'Automation not found')
      chat.manageChannel(current.channel_id, user)
      return c.json(fire(current))
    })

    app.get('/api/automations/:id/runs', c => {
      const user = c.get('user')
      const current = db.select().from(automations).where(eq(automations.id, c.req.param('id'))).get()
      if (!current) fail(404, 'AUTOMATION_NOT_FOUND', 'Automation not found')
      chat.access(current.channel_id, user.id)
      const runs = db.select().from(automationRuns)
        .where(eq(automationRuns.automation_id, current.id))
        .orderBy(desc(automationRuns.started_at))
        .limit(30)
        .all()
      return c.json(runs)
    })
  }

  return { registerRoutes, onWebhookMessage, fire, tick, close: () => clearInterval(timer) }
}

export type AutomationService = ReturnType<typeof createAutomationService>
