import { requireUploadedImage } from './upload-access.js'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { webhookCreateSchema, webhookIncomingSchema } from '@chiorim/shared'
import type { Webhook } from '@chiorim/shared'
import type { App, Services } from './app.js'
import { users, webhooks } from './db.js'
import type { WebhookRow } from './db.js'
import { body, fail } from './errors.js'
import { randomHex, sha256 } from './security.js'

const dto = ({ token_hash: _, ...row }: WebhookRow): Webhook => row

function formatGitHubWebhook(event: string, raw: Record<string, any>): { content: string; username: string } | null {
  const repo = raw.repository?.full_name ?? raw.repository?.name ?? 'repository'
  const sender = raw.sender?.login ?? 'github'
  if (event === 'push') {
    const branch = String(raw.ref ?? '').replace(/^refs\/heads\//, '') || 'main'
    const commits = Array.isArray(raw.commits) ? raw.commits : []
    const lines = commits.slice(0, 6).map((cm: any) => {
      const sha = String(cm.id ?? '').slice(0, 7)
      const msg = String(cm.message ?? '').split('\n')[0]
      const url = cm.url ? `([\`${sha}\`](${cm.url}))` : `\`${sha}\``
      return `- ${url} ${msg} — _${cm.author?.name ?? sender}_`
    })
    const more = commits.length > 6 ? `\n- _…另有 ${commits.length - 6} 条提交_` : ''
    const compare = raw.compare ? ` · [查看 Diff](${raw.compare})` : ''
    return {
      username: `GitHub · ${repo}`,
      content: `🚀 **Push 到 \`${repo}\` (${branch})** — ${commits.length} 条提交 by **${sender}**${compare}\n${lines.join('\n')}${more}`.trim(),
    }
  }
  if (event === 'pull_request' && raw.pull_request) {
    const pr = raw.pull_request
    const action = raw.action === 'closed' && pr.merged ? 'merged' : (raw.action ?? 'updated')
    const icon = action === 'merged' ? '🟣' : action === 'closed' ? '🔴' : '🟢'
    return {
      username: `GitHub · ${repo}`,
      content: `${icon} **PR #${pr.number} ${action}**: [${pr.title}](${pr.html_url ?? ''})\n- 仓库：\`${repo}\` · \`${pr.head?.ref ?? '?'}\` → \`${pr.base?.ref ?? '?'}\` · 作者：**${sender}**`,
    }
  }
  if (event === 'issues' && raw.issue) {
    const issue = raw.issue
    const icon = raw.action === 'closed' ? '✅' : '📋'
    return {
      username: `GitHub · ${repo}`,
      content: `${icon} **Issue #${issue.number} ${raw.action ?? 'updated'}**: [${issue.title}](${issue.html_url ?? ''})\n- 仓库：\`${repo}\` · 操作人：**${sender}**`,
    }
  }
  if (event === 'workflow_run' && raw.workflow_run) {
    const run = raw.workflow_run
    const ok = run.conclusion === 'success'
    const icon = run.status !== 'completed' ? '⏳' : ok ? '✅' : '❌'
    return {
      username: `GitHub Actions · ${repo}`,
      content: `${icon} **CI ${run.name ?? 'Workflow'}** (${run.conclusion ?? run.status}) — \`${run.head_branch ?? ''}\`\n- [查看运行详情](${run.html_url ?? ''}) · 触发者：**${sender}**`,
    }
  }
  return null
}

function formatGitLabWebhook(event: string, raw: Record<string, any>): { content: string; username: string } | null {
  const repo = raw.project?.path_with_namespace ?? raw.project?.name ?? 'project'
  const actor = raw.user?.name ?? raw.user_name ?? 'gitlab'
  const kind = raw.object_kind ?? event.toLowerCase()
  if (kind === 'push' || event === 'Push Hook') {
    const branch = String(raw.ref ?? '').replace(/^refs\/heads\//, '') || 'main'
    const commits = Array.isArray(raw.commits) ? raw.commits : []
    const lines = commits.slice(0, 6).map((cm: any) => `- [\`${String(cm.id ?? '').slice(0, 7)}\`](${cm.url ?? ''}) ${String(cm.message ?? '').split('\n')[0]}`)
    return {
      username: `GitLab · ${repo}`,
      content: `🦊 **Push 到 \`${repo}\` (${branch})** — ${commits.length} 条提交 by **${actor}**\n${lines.join('\n')}`.trim(),
    }
  }
  if (kind === 'merge_request' && raw.object_attributes) {
    const mr = raw.object_attributes
    const icon = mr.state === 'merged' ? '🟣' : mr.state === 'closed' ? '🔴' : '🟢'
    return {
      username: `GitLab · ${repo}`,
      content: `${icon} **MR !${mr.iid} ${mr.action ?? mr.state}**: [${mr.title}](${mr.url ?? ''})\n- \`${mr.source_branch ?? '?'}\` → \`${mr.target_branch ?? '?'}\` · 作者：**${actor}**`,
    }
  }
  if (kind === 'pipeline' && raw.object_attributes) {
    const p = raw.object_attributes
    const icon = p.status === 'success' ? '✅' : p.status === 'failed' ? '❌' : '⏳'
    return {
      username: `GitLab CI · ${repo}`,
      content: `${icon} **Pipeline #${p.id} ${p.status}** — \`${p.ref ?? ''}\` (${repo})`,
    }
  }
  return null
}

export function registerWebhooks(app: App, { chat, db, engine, limits, automation, opsLog, permissions }: Services) {
  app.get('/api/channels/:id/webhooks', c => {
    const channel = chat.manageChannel(c.req.param('id'), c.get('user'))
    return c.json(db.select().from(webhooks).where(eq(webhooks.channel_id, channel.id)).orderBy(webhooks.created_at).all().map(dto))
  })

  app.post('/api/channels/:id/webhooks', async c => {
    const input = await body(c, webhookCreateSchema)
    requireUploadedImage(db, c.get('user').id, input.avatar_url)
    const user = c.get('user')
    const channel = chat.manageChannel(c.req.param('id'), user)
    const token = `chior_wh_${randomHex()}`
    const row = db.insert(webhooks).values({ ...input, id: randomUUID(), channel_id: channel.id,
      token_hash: sha256(token), created_by: user.id, created_at: Date.now() }).returning().get()
    return c.json({ ...dto(row), token, url: '/api/webhooks/in/' + token }, 201)
  })

  app.delete('/api/webhooks/:id', c => {
    const row = db.select().from(webhooks).where(eq(webhooks.id, c.req.param('id'))).get()
    if (!row) fail(404, 'WEBHOOK_NOT_FOUND', 'Webhook not found')
    chat.manageChannel(row.channel_id, c.get('user'))
    db.delete(webhooks).where(eq(webhooks.id, row.id)).run()
    return c.json({ ok: true } as const)
  })

  app.post('/api/webhooks/in/:token', async c => {
    const token = c.req.param('token')
    if (!/^chior_wh_[a-f0-9]{64}$/.test(token)) fail(404, 'WEBHOOK_NOT_FOUND', 'Webhook not found')
    const hash = sha256(token)
    const row = db.select().from(webhooks).where(eq(webhooks.token_hash, hash)).get()
    if (!row) fail(404, 'WEBHOOK_NOT_FOUND', 'Webhook not found')
    limits.webhook(c, row.id)
    const ghEvent = c.req.header('X-GitHub-Event')
    const glEvent = c.req.header('X-Gitlab-Event')
    let input: { content: string; username?: string; trigger_bots: boolean }
    if (ghEvent || glEvent) {
      const raw = await c.req.json().catch(() => null) as Record<string, any> | null
      if (!raw || typeof raw !== 'object') fail(400, 'INVALID_JSON', 'Expected JSON webhook payload')
      const formatted = ghEvent ? formatGitHubWebhook(ghEvent, raw) : formatGitLabWebhook(glEvent!, raw)
      input = formatted
        ? { content: formatted.content, username: formatted.username, trigger_bots: false }
        : { content: `🔔 **${ghEvent ? `GitHub (${ghEvent})` : `GitLab (${glEvent})`}**\n\`\`\`json\n${JSON.stringify(raw, null, 2).slice(0, 4000)}\n\`\`\``, username: ghEvent ? 'GitHub' : 'GitLab', trigger_bots: false }
    } else {
      input = await body(c, webhookIncomingSchema)
    }
    const current = db.select({ webhook: webhooks, disabled: users.disabled }).from(webhooks)
      .innerJoin(users, eq(users.id, webhooks.created_by)).where(eq(webhooks.token_hash, hash)).get()
    if (!current || current.disabled) fail(404, 'WEBHOOK_NOT_FOUND', 'Webhook not found')
    const channel = chat.channelRow(current.webhook.channel_id)
    const access = permissions.resolveChannelPermissions(current.webhook.created_by, channel)
    if (channel.archived_at || !access.has('view_channel') || !access.has('send_messages')) {
      fail(403, 'WEBHOOK_FORBIDDEN', 'Webhook cannot send to this channel')
    }
    const message = chat.insert({
      channel_id: channel.id,
      author_id: current.webhook.created_by,
      content: input.content,
      webhook_name: input.username ?? current.webhook.name,
      board_status: channel.type === 'board' ? 'open' : null,
      board_stage: channel.type === 'board' ? 'todo' : null,
    })
    const result = chat.created(message)
    opsLog.log('info', 'webhook', `Incoming webhook "${input.username ?? current.webhook.name}" posted to #${channel.name}`)
    if (input.trigger_bots) engine.trigger(message)
    automation.onWebhookMessage(current.webhook.id, input.username ?? current.webhook.name, message)
    return c.json(result, 201)
  })
}
