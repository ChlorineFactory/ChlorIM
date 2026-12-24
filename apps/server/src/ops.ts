import { randomUUID } from 'node:crypto'
import { CHIORIM_VERSION } from '@chiorim/shared'
import type { OpsLogEntry, OpsOverview, SystemVersion } from '@chiorim/shared'
import type { App, Services } from './app.js'
import { adminOnly } from './auth.js'
import { queuedRuns, users } from './db.js'
import { registerBackup } from './backup.js'

export const CURRENT_VERSION = CHIORIM_VERSION
const MAX_LOGS = 500
const RELEASE_REPO = 'ChlorineFactory/ChlorIM'

export function createOpsLog() {
  const entries: OpsLogEntry[] = []

  function log(
    level: OpsLogEntry['level'],
    category: OpsLogEntry['category'],
    message: string,
    meta?: Record<string, unknown>,
  ) {
    entries.push({
      id: randomUUID(),
      ts: Date.now(),
      level,
      category,
      message: message.slice(0, 1000),
      ...(meta ? { meta } : {}),
    })
    if (entries.length > MAX_LOGS) entries.splice(0, entries.length - MAX_LOGS)
  }

  function list(limit = 100, category?: OpsLogEntry['category']): OpsLogEntry[] {
    const filtered = category ? entries.filter(e => e.category === category) : entries
    return filtered.slice(-Math.min(500, Math.max(1, limit))).reverse()
  }

  return { log, list }
}

export type OpsLog = ReturnType<typeof createOpsLog>

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map(n => Number(n) || 0)
  const pb = b.replace(/^v/i, '').split('.').map(n => Number(n) || 0)
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0)
  }
  return 0
}

export function registerOps(app: App, services: Services) {
  const { db, sqlite, realtime, engine, opsLog } = services
  registerBackup(app, services)
  let cachedVersion: SystemVersion | undefined

  app.get('/api/admin/ops/overview', c => {
    adminOnly(c.get('user'))
    const mem = process.memoryUsage()
    let dbSizeKb = 0
    try {
      const pages = sqlite.pragma('page_count', { simple: true }) as number
      const pageSize = sqlite.pragma('page_size', { simple: true }) as number
      dbSizeKb = Math.round((pages * pageSize) / 1024)
    } catch { /* ignore */ }

    const userNames = new Map(
      db.select({ id: users.id, username: users.username }).from(users).all().map(u => [u.id, u.username]),
    )
    const activeRuns = engine.activeRuns().map(run => ({
      run_id: run.run_id,
      message_id: run.message_id,
      channel_id: run.channel_id,
      bot_id: run.bot_id,
      bot_username: userNames.get(run.bot_id) ?? run.bot_id,
      started_at: run.started_at,
    }))
    const queued = db.select({
      message_id: queuedRuns.message_id, channel_id: queuedRuns.channel_id,
      bot_id: queuedRuns.bot_id, created_at: queuedRuns.created_at,
    }).from(queuedRuns).all().map(item => ({
      message_id: item.message_id,
      channel_id: item.channel_id,
      bot_id: item.bot_id,
      bot_username: userNames.get(item.bot_id) ?? item.bot_id,
      created_at: item.created_at,
    }))
    const devices = realtime.executionDevices().map(({ device, version }) => ({
      ...device, version,
      metrics: device.online ? realtime.getMetrics(device.bot_id) ?? null : null,
    }))

    const payload: OpsOverview = {
      version: CURRENT_VERSION,
      uptime_s: Math.floor(process.uptime()),
      memory_mb: {
        rss: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
        heap_used: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
        heap_total: Math.round((mem.heapTotal / 1024 / 1024) * 10) / 10,
      },
      db_size_kb: dbSizeKb,
      clients_online: realtime.clients.size,
      active_runs: activeRuns,
      queued_runs: queued,
      devices,
    }
    return c.json(payload)
  })

  app.get('/api/admin/ops/logs', c => {
    adminOnly(c.get('user'))
    const limit = Number(c.req.query('limit')) || 100
    const rawCat = c.req.query('category')
    const category = rawCat && ['bridge', 'run', 'automation', 'webhook', 'system'].includes(rawCat)
      ? rawCat as OpsLogEntry['category']
      : undefined
    return c.json(opsLog.list(limit, category))
  })

  app.get('/api/admin/system/version', async c => {
    adminOnly(c.get('user'))
    const force = c.req.query('refresh') === '1'
    if (!force && cachedVersion && Date.now() - cachedVersion.checked_at < 15 * 60_000) {
      return c.json(cachedVersion)
    }
    try {
      const resp = await fetch(`https://api.github.com/repos/${RELEASE_REPO}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': `ChiorIM/${CURRENT_VERSION}` },
        signal: AbortSignal.timeout(4000),
      })
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
      const data = await resp.json() as { tag_name?: string; html_url?: string; body?: string }
      const latest = data.tag_name?.replace(/^v/i, '') ?? null
      cachedVersion = {
        current: CURRENT_VERSION,
        latest,
        update_available: Boolean(latest && compareSemver(latest, CURRENT_VERSION) > 0),
        release_url: data.html_url ?? null,
        notes: (data.body ?? '').slice(0, 4000),
        checked_at: Date.now(),
      }
    } catch {
      cachedVersion = {
        current: CURRENT_VERSION,
        latest: null,
        update_available: false,
        release_url: `https://github.com/${RELEASE_REPO}/releases`,
        notes: '',
        checked_at: Date.now(),
      }
    }
    return c.json(cachedVersion)
  })
}
