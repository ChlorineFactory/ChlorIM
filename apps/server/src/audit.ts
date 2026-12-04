import { randomUUID } from 'node:crypto'
import { desc, eq } from 'drizzle-orm'
import type { AuditLog } from '@chiorim/shared'
import type { App, Services } from './app.js'
import { auditLogs, users } from './db.js'
import type { Database } from './db.js'
import { adminOnly } from './auth.js'

export function createAuditService(db: Database) {
  function record(actorId: string, action: string, targetType: string, targetId: string | null, summary: string) {
    try {
      db.insert(auditLogs).values({
        id: randomUUID(),
        actor_id: actorId,
        action,
        target_type: targetType,
        target_id: targetId,
        summary: summary.slice(0, 600),
        created_at: Date.now(),
      }).run()
    } catch {
      // Never block primary action if audit write fails.
    }
  }

  function list(limit = 100, action?: string): AuditLog[] {
    const rows = db.select({
      id: auditLogs.id,
      actor_id: auditLogs.actor_id,
      actor_name: users.display_name,
      action: auditLogs.action,
      target_type: auditLogs.target_type,
      target_id: auditLogs.target_id,
      summary: auditLogs.summary,
      created_at: auditLogs.created_at,
    }).from(auditLogs)
      .innerJoin(users, eq(users.id, auditLogs.actor_id))
      .where(action ? eq(auditLogs.action, action) : undefined)
      .orderBy(desc(auditLogs.created_at))
      .limit(Math.min(Math.max(limit, 1), 300))
      .all()
    return rows
  }

  return { record, list }
}

export type AuditService = ReturnType<typeof createAuditService>

export function registerAudit(app: App, { audit }: Services) {
  app.get('/api/admin/audit-logs', c => {
    adminOnly(c.get('user'))
    const limit = Number(c.req.query('limit') ?? 100)
    const action = c.req.query('action')?.trim() || undefined
    return c.json(audit.list(Number.isFinite(limit) ? limit : 100, action))
  })
}
