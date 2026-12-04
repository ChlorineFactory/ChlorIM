import { randomUUID } from 'node:crypto'
import { and, desc, eq, gte, isNull, or } from 'drizzle-orm'
import {
  policyRuleCreateSchema, skillCreateSchema, skillPatchSchema,
} from '@chiorim/shared'
import type { PolicyAction, PolicyRule, Skill, UsageSummary } from '@chiorim/shared'
import type { App, Services } from './app.js'
import { adminOnly } from './auth.js'
import { bots, policyRules, providers, skills, usageLogs, users } from './db.js'
import type { Database, PolicyRuleRow } from './db.js'
import { body, fail } from './errors.js'

const MODEL_PRICES: Array<[RegExp, number, number]> = [
  [/claude-3\.7|claude-sonnet-4|claude-3-5-sonnet/i, 3.0, 15.0],
  [/claude-opus|claude-3-opus/i, 15.0, 75.0],
  [/claude-.*haiku/i, 0.8, 4.0],
  [/gpt-4o-mini/i, 0.15, 0.6],
  [/gpt-4o|gpt-4\.1/i, 2.5, 10.0],
  [/o1|o3|o4/i, 3.0, 12.0],
  [/gemini-2\.5-pro|gemini-1\.5-pro/i, 1.25, 10.0],
  [/gemini.*flash/i, 0.15, 0.6],
  [/deepseek-reasoner|deepseek-r1/i, 0.55, 2.19],
  [/deepseek/i, 0.27, 1.1],
  [/qwen/i, 0.4, 1.2],
]

export function estimateTokens(text: string): number {
  if (!text) return 0
  return Math.max(1, Math.ceil(text.length / 3.5))
}

export function estimateCostUsd(model: string | null | undefined, inputTokens: number, outputTokens: number): number {
  const m = model ?? ''
  const matched = MODEL_PRICES.find(([re]) => re.test(m))
  const [inPerM, outPerM] = matched ? [matched[1], matched[2]] : [1.0, 3.0]
  const cost = (inputTokens * inPerM + outputTokens * outPerM) / 1_000_000
  return Math.round(cost * 1_000_000) / 1_000_000
}

function startOfTodayMs() {
  const now = new Date()
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
}

function matchPattern(pattern: string, input: string): boolean {
  const cleaned = pattern.trim()
  if (!cleaned) return false
  try {
    if (cleaned.startsWith('/') && cleaned.endsWith('/') && cleaned.length > 2) {
      return new RegExp(cleaned.slice(1, -1), 'i').test(input)
    }
    return new RegExp(cleaned, 'i').test(input)
  } catch {
    return input.toLowerCase().includes(cleaned.toLowerCase())
  }
}

export function createGovernance(db: Database) {
  function recordUsage(entry: {
    botId: string
    channelId: string
    messageId?: string | null
    model?: string | null
    inputTokens: number
    outputTokens: number
    durationMs: number
  }) {
    const cost = estimateCostUsd(entry.model, entry.inputTokens, entry.outputTokens)
    db.insert(usageLogs).values({
      id: randomUUID(),
      bot_id: entry.botId,
      channel_id: entry.channelId,
      message_id: entry.messageId ?? null,
      model: entry.model ?? null,
      input_tokens: Math.max(0, Math.round(entry.inputTokens)),
      output_tokens: Math.max(0, Math.round(entry.outputTokens)),
      duration_ms: Math.max(0, Math.round(entry.durationMs)),
      estimated_cost_usd: cost,
      created_at: Date.now(),
    }).run()
    return cost
  }

  function todaySpentForBot(botId: string): number {
    const since = startOfTodayMs()
    const rows = db.select({ cost: usageLogs.estimated_cost_usd }).from(usageLogs)
      .where(and(eq(usageLogs.bot_id, botId), gte(usageLogs.created_at, since))).all()
    return Math.round(rows.reduce((sum, r) => sum + r.cost, 0) * 1_000_000) / 1_000_000
  }

  function todaySpentGlobal(): number {
    const since = startOfTodayMs()
    const rows = db.select({ cost: usageLogs.estimated_cost_usd }).from(usageLogs)
      .where(gte(usageLogs.created_at, since)).all()
    return Math.round(rows.reduce((sum, r) => sum + r.cost, 0) * 1_000_000) / 1_000_000
  }

  function checkBudget(botId: string, botDailyBudget: number | null | undefined): { ok: true } | { ok: false; reason: string } {
    if (botDailyBudget !== null && botDailyBudget !== undefined && botDailyBudget >= 0) {
      const spent = todaySpentForBot(botId)
      if (spent >= botDailyBudget) {
        return { ok: false, reason: `已触发单 Bot 日预算熔断（今日 $${spent.toFixed(4)} / 限额 $${botDailyBudget.toFixed(2)}）` }
      }
    }
    const globalLimit = Number(process.env.CHIORIM_GLOBAL_DAILY_BUDGET_USD)
    if (Number.isFinite(globalLimit) && globalLimit > 0) {
      const spent = todaySpentGlobal()
      if (spent >= globalLimit) {
        return { ok: false, reason: `已触发全局日预算熔断（今日 $${spent.toFixed(4)} / 限额 $${globalLimit.toFixed(2)}）` }
      }
    }
    return { ok: true }
  }

  function evaluatePolicy(workspaceId: string | null, channelId: string, candidate: string): { action: PolicyAction; rule?: PolicyRuleRow } {
    if (!candidate.trim()) return { action: 'allow' }
    const rules = db.select().from(policyRules).where(or(
      eq(policyRules.channel_id, channelId),
      workspaceId ? and(isNull(policyRules.channel_id), eq(policyRules.workspace_id, workspaceId)) : isNull(policyRules.workspace_id),
      and(isNull(policyRules.channel_id), isNull(policyRules.workspace_id)),
    )).all()

    const severity: Record<PolicyAction, number> = { allow: 0, ask: 1, deny: 2 }
    const specificity = (r: PolicyRuleRow) => r.channel_id ? 3 : r.workspace_id ? 2 : 1
    let winner: PolicyRuleRow | undefined
    for (const rule of rules) {
      if (!matchPattern(rule.pattern, candidate)) continue
      if (!winner) { winner = rule; continue }
      const diffSpec = specificity(rule) - specificity(winner)
      if (diffSpec > 0 || (diffSpec === 0 && severity[rule.action] > severity[winner.action])) {
        winner = rule
      }
    }
    return winner ? { action: winner.action, rule: winner } : { action: 'allow' }
  }

  function buildSkillContext(workspaceId: string | null): string {
    const rows = db.select().from(skills).where(
      workspaceId
        ? or(eq(skills.scope, 'global'), and(eq(skills.scope, 'workspace'), eq(skills.workspace_id, workspaceId)))
        : eq(skills.scope, 'global'),
    ).orderBy(desc(skills.created_at)).limit(20).all()
    if (!rows.length) return ''
    const lines = ['[Workspace Skills & Conventions]']
    let budget = 3500
    for (const row of rows) {
      const block = `- /${row.slug} (${row.name}): ${row.description || row.prompt_body.slice(0, 140)}`
      if (block.length > budget) break
      lines.push(block)
      budget -= block.length
    }
    return lines.length > 1 ? lines.join('\n') : ''
  }

  function summary(days = 7): UsageSummary {
    const clampedDays = Math.min(90, Math.max(1, Math.round(days)))
    const since = Date.now() - clampedDays * 86_400_000
    const today = startOfTodayMs()
    const rows = db.select().from(usageLogs).where(gte(usageLogs.created_at, since)).orderBy(desc(usageLogs.created_at)).all()
    const allBots = db.select({ bot: bots, user: users }).from(bots).innerJoin(users, eq(bots.user_id, users.id)).all()
    const botInfo = new Map(allBots.map(({ bot, user }) => [user.id, { user, bot }]))

    const totals = { runs: 0, input_tokens: 0, output_tokens: 0, estimated_cost_usd: 0, today_cost_usd: 0 }
    const grouped = new Map<string, UsageSummary['by_bot'][number]>()
    for (const { bot, user } of allBots) {
      if (user.disabled) continue
      grouped.set(user.id, {
        bot_id: user.id,
        username: user.username,
        display_name: user.display_name,
        runs: 0,
        input_tokens: 0,
        output_tokens: 0,
        estimated_cost_usd: 0,
        today_cost_usd: 0,
        daily_budget_usd: bot.daily_budget_usd ?? null,
      })
    }

    for (const row of rows) {
      totals.runs += 1
      totals.input_tokens += row.input_tokens
      totals.output_tokens += row.output_tokens
      totals.estimated_cost_usd += row.estimated_cost_usd
      if (row.created_at >= today) totals.today_cost_usd += row.estimated_cost_usd

      let bucket = grouped.get(row.bot_id)
      if (!bucket) {
        const info = botInfo.get(row.bot_id)
        bucket = {
          bot_id: row.bot_id,
          username: info?.user.username ?? row.bot_id,
          display_name: info?.user.display_name ?? row.bot_id,
          runs: 0, input_tokens: 0, output_tokens: 0, estimated_cost_usd: 0, today_cost_usd: 0,
          daily_budget_usd: info?.bot.daily_budget_usd ?? null,
        }
        grouped.set(row.bot_id, bucket)
      }
      bucket.runs += 1
      bucket.input_tokens += row.input_tokens
      bucket.output_tokens += row.output_tokens
      bucket.estimated_cost_usd += row.estimated_cost_usd
      if (row.created_at >= today) bucket.today_cost_usd += row.estimated_cost_usd
    }

    const round = (n: number) => Math.round(n * 1_000_000) / 1_000_000
    totals.estimated_cost_usd = round(totals.estimated_cost_usd)
    totals.today_cost_usd = round(totals.today_cost_usd)

    const by_bot = [...grouped.values()]
      .map(b => ({ ...b, estimated_cost_usd: round(b.estimated_cost_usd), today_cost_usd: round(b.today_cost_usd) }))
      .sort((a, b) => b.estimated_cost_usd - a.estimated_cost_usd || b.runs - a.runs)

    const recent = rows.slice(0, 50).map(r => ({
      ...r,
      bot_username: botInfo.get(r.bot_id)?.user.username ?? r.bot_id,
    }))
    return { days: clampedDays, totals, by_bot, recent }
  }

  return { recordUsage, checkBudget, evaluatePolicy, buildSkillContext, summary }
}

export type GovernanceService = ReturnType<typeof createGovernance>

export function registerGovernance(app: App, { db, secret, governance, audit }: Services) {
  // Token usage ledger
  app.get('/api/usage/summary', c => {
    const days = Number(c.req.query('days')) || 7
    return c.json(governance.summary(days))
  })

  // Directory/channel command policy matrix
  app.get('/api/policies', c => {
    const workspaceId = c.req.query('workspace_id')
    const channelId = c.req.query('channel_id')
    const rows = db.select().from(policyRules).orderBy(desc(policyRules.created_at)).all().filter(r => {
      if (channelId && r.channel_id && r.channel_id !== channelId) return false
      if (workspaceId && r.workspace_id && r.workspace_id !== workspaceId) return false
      return true
    })
    return c.json(rows as PolicyRule[])
  })
  app.post('/api/policies', async c => {
    const user = c.get('user')
    adminOnly(user)
    const input = await body(c, policyRuleCreateSchema)
    const row = db.insert(policyRules).values({
      id: randomUUID(),
      workspace_id: input.workspace_id ?? null,
      channel_id: input.channel_id ?? null,
      pattern: input.pattern,
      action: input.action,
      description: input.description,
      created_by: user.id,
      created_at: Date.now(),
    }).returning().get()
    audit.record(user.id, 'policy.create', 'policy', row.id, `新增权限策略 [${row.action}] ${row.pattern}`)
    return c.json(row as PolicyRule, 201)
  })
  app.delete('/api/policies/:id', c => {
    const actor = c.get('user')
    adminOnly(actor)
    const id = c.req.param('id')
    const deleted = db.delete(policyRules).where(eq(policyRules.id, id)).run()
    if (!deleted.changes) fail(404, 'POLICY_NOT_FOUND', 'Policy rule not found')
    audit.record(actor.id, 'policy.delete', 'policy', id, `删除权限策略 ${id}`)
    return c.json({ ok: true as const })
  })

  // Unified Skill & Prompt Template Library
  app.get('/api/skills', c => {
    const workspaceId = c.req.query('workspace_id')
    const rows = db.select().from(skills).orderBy(desc(skills.created_at)).all().filter(r =>
      r.scope === 'global' || !workspaceId || r.workspace_id === workspaceId,
    )
    return c.json(rows as Skill[])
  })
  app.post('/api/skills', async c => {
    const user = c.get('user')
    const input = await body(c, skillCreateSchema)
    if (db.select().from(skills).where(eq(skills.slug, input.slug)).get()) {
      fail(409, 'SKILL_EXISTS', `Skill slug "/${input.slug}" already exists`)
    }
    const row = db.insert(skills).values({
      id: randomUUID(),
      slug: input.slug,
      name: input.name,
      description: input.description,
      prompt_body: input.prompt_body,
      scope: input.scope,
      workspace_id: input.scope === 'workspace' ? (input.workspace_id ?? null) : null,
      created_by: user.id,
      created_at: Date.now(),
    }).returning().get()
    return c.json(row as Skill, 201)
  })
  app.patch('/api/skills/:id', async c => {
    const user = c.get('user')
    const existing = db.select().from(skills).where(eq(skills.id, c.req.param('id'))).get()
    if (!existing) fail(404, 'SKILL_NOT_FOUND', 'Skill not found')
    if (!user.is_admin && existing.created_by !== user.id) fail(403, 'FORBIDDEN', 'Skill author or admin required')
    const patch = await body(c, skillPatchSchema)
    if (patch.slug && patch.slug !== existing.slug && db.select().from(skills).where(eq(skills.slug, patch.slug)).get()) {
      fail(409, 'SKILL_EXISTS', `Skill slug "/${patch.slug}" already exists`)
    }
    const updated = db.update(skills).set({
      ...(patch.slug !== undefined ? { slug: patch.slug } : {}),
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.prompt_body !== undefined ? { prompt_body: patch.prompt_body } : {}),
      ...(patch.scope !== undefined ? { scope: patch.scope } : {}),
      ...(patch.workspace_id !== undefined ? { workspace_id: patch.workspace_id } : {}),
    }).where(eq(skills.id, existing.id)).returning().get()
    return c.json(updated as Skill)
  })
  app.delete('/api/skills/:id', c => {
    const user = c.get('user')
    const existing = db.select().from(skills).where(eq(skills.id, c.req.param('id'))).get()
    if (!existing) fail(404, 'SKILL_NOT_FOUND', 'Skill not found')
    if (!user.is_admin && existing.created_by !== user.id) fail(403, 'FORBIDDEN', 'Skill author or admin required')
    db.delete(skills).where(eq(skills.id, existing.id)).run()
    return c.json({ ok: true as const })
  })

  // Optional Whisper audio transcription proxy using a configured OpenAI-compatible Provider
  app.post('/api/audio/transcribe', async c => {
    const form = await c.req.formData().catch(() => null)
    const file = form?.get('file')
    if (!(file instanceof File) || file.size === 0) fail(400, 'AUDIO_REQUIRED', 'An audio file is required')
    if (file.size > 12 * 1024 * 1024) fail(413, 'AUDIO_TOO_LARGE', 'Audio file exceeds 12 MiB limit')

    const requestedProviderId = typeof form?.get('provider_id') === 'string' ? String(form.get('provider_id')) : undefined
    const model = (typeof form?.get('model') === 'string' && String(form.get('model')).trim()) || 'whisper-1'
    const provider = requestedProviderId
      ? db.select().from(providers).where(and(eq(providers.id, requestedProviderId), eq(providers.type, 'openai_compat'))).get()
      : db.select().from(providers).where(eq(providers.type, 'openai_compat')).get()
    if (!provider) fail(400, 'NO_WHISPER_PROVIDER', 'No OpenAI-compatible Provider configured for Whisper transcription')

    const apiKey = secret.decrypt(provider.api_key_enc)
    const upstreamForm = new FormData()
    upstreamForm.append('file', file, file.name || 'voice.webm')
    upstreamForm.append('model', model)
    const base = provider.base_url.replace(/\/+$/, '').replace(/\/chat\/completions$/, '')
    const url = base.endsWith('/audio/transcriptions') ? base : `${base}/audio/transcriptions`
    const res = await fetch(url, {
      method: 'POST',
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      body: upstreamForm,
      signal: AbortSignal.timeout(30_000),
    })
    if (!res.ok) fail(502, 'TRANSCRIBE_FAILED', `Upstream transcription returned HTTP ${res.status}`)
    const data = await res.json().catch(() => ({})) as { text?: unknown }
    return c.json({ text: typeof data.text === 'string' ? data.text.trim() : '' })
  })
}
