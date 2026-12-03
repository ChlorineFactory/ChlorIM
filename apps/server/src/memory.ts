import { randomUUID } from 'node:crypto'
import { and, desc, eq, isNull, or } from 'drizzle-orm'
import { idSchema, memoryCreateSchema, memoryPatchSchema } from '@chiorim/shared'
import type { Memory } from '@chiorim/shared'
import type { App, Services } from './app.js'
import { users, workspaceMemories } from './db.js'
import type { Database, WorkspaceMemoryRow } from './db.js'
import { body, fail, parse } from './errors.js'

export function buildMemoryContext(db: Database, workspaceId: string | null, channelId: string, maxChars = 8000): string {
  const scope = workspaceId
    ? or(eq(workspaceMemories.channel_id, channelId), and(eq(workspaceMemories.workspace_id, workspaceId), isNull(workspaceMemories.channel_id)))
    : eq(workspaceMemories.channel_id, channelId)
  const rows = db.select().from(workspaceMemories)
    .where(and(eq(workspaceMemories.pinned, true), scope))
    .orderBy(desc(workspaceMemories.updated_at))
    .limit(30)
    .all()
  if (!rows.length) return ''

  const lines: string[] = ['Shared Workspace & Channel Memory (always respect these project notes & decisions):']
  let used = lines[0].length
  for (const row of rows) {
    const tagSuffix = row.tags_json.length ? ` [${row.tags_json.join(', ')}]` : ''
    const scopeLabel = row.channel_id ? 'Channel' : 'Workspace'
    const entry = `- (${scopeLabel}) ${row.title}${tagSuffix}: ${row.content.trim()}`
    if (used + entry.length + 1 > maxChars) break
    lines.push(entry)
    used += entry.length + 1
  }
  return lines.length > 1 ? lines.join('\n') : ''
}

export function registerMemories(app: App, { db, chat }: Services) {
  function toDto(row: WorkspaceMemoryRow): Memory {
    const author = db.select({ display_name: users.display_name }).from(users).where(eq(users.id, row.created_by)).get()
    return {
      id: row.id,
      workspace_id: row.workspace_id,
      channel_id: row.channel_id,
      title: row.title,
      content: row.content,
      tags: row.tags_json,
      pinned: row.pinned,
      created_by: row.created_by,
      author_name: author?.display_name ?? 'Unknown',
      created_at: row.created_at,
      updated_at: row.updated_at,
    }
  }

  app.get('/api/memories', c => {
    const user = c.get('user')
    const rawChannel = c.req.query('channel_id')
    const rawWorkspace = c.req.query('workspace_id')
    if (rawChannel) {
      const channel = chat.access(parse(idSchema, rawChannel), user.id)
      const wsId = rawWorkspace ? parse(idSchema, rawWorkspace) : channel.workspace_id
      const condition = wsId
        ? or(eq(workspaceMemories.channel_id, channel.id), and(eq(workspaceMemories.workspace_id, wsId), isNull(workspaceMemories.channel_id)))
        : eq(workspaceMemories.channel_id, channel.id)
      const rows = db.select().from(workspaceMemories).where(condition)
        .orderBy(desc(workspaceMemories.pinned), desc(workspaceMemories.updated_at)).all()
      return c.json(rows.map(toDto))
    }
    if (rawWorkspace) {
      const ws = chat.workspaceRow(parse(idSchema, rawWorkspace))
      const rows = db.select().from(workspaceMemories)
        .where(and(eq(workspaceMemories.workspace_id, ws.id), isNull(workspaceMemories.channel_id)))
        .orderBy(desc(workspaceMemories.pinned), desc(workspaceMemories.updated_at)).all()
      return c.json(rows.map(toDto))
    }
    const visibleIds = new Set(chat.visible(user.id).map(room => room.id))
    const rows = db.select().from(workspaceMemories)
      .orderBy(desc(workspaceMemories.pinned), desc(workspaceMemories.updated_at))
      .limit(100)
      .all()
      .filter(row => !row.channel_id || visibleIds.has(row.channel_id))
    return c.json(rows.map(toDto))
  })

  app.post('/api/memories', async c => {
    const user = c.get('user')
    const input = await body(c, memoryCreateSchema)
    let workspaceId = input.workspace_id ?? null
    let channelId = input.channel_id ?? null
    if (channelId) {
      const channel = chat.access(channelId, user.id)
      channelId = channel.id
      if (!workspaceId) workspaceId = channel.workspace_id
    } else if (workspaceId) {
      chat.workspaceRow(workspaceId)
    } else {
      fail(400, 'INVALID_SCOPE', 'Specify workspace_id or channel_id for shared memory')
    }
    const now = Date.now()
    const row = db.insert(workspaceMemories).values({
      id: randomUUID(),
      workspace_id: workspaceId,
      channel_id: channelId,
      title: input.title,
      content: input.content,
      tags_json: input.tags,
      pinned: input.pinned,
      created_by: user.id,
      created_at: now,
      updated_at: now,
    }).returning().get()
    return c.json(toDto(row), 201)
  })

  app.patch('/api/memories/:id', async c => {
    const user = c.get('user')
    const patch = await body(c, memoryPatchSchema)
    const row = db.select().from(workspaceMemories).where(eq(workspaceMemories.id, c.req.param('id'))).get()
    if (!row) fail(404, 'MEMORY_NOT_FOUND', 'Memory entry not found')
    if (row.channel_id) chat.access(row.channel_id, user.id)
    if (!user.is_admin && row.created_by !== user.id) {
      if (!row.channel_id || chat.channelRow(row.channel_id).created_by !== user.id) {
        fail(403, 'FORBIDDEN', 'Author, channel owner or administrator required')
      }
    }
    const updates = {
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.content !== undefined ? { content: patch.content } : {}),
      ...(patch.tags !== undefined ? { tags_json: patch.tags } : {}),
      ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
      updated_at: Date.now(),
    }
    const updated = db.update(workspaceMemories).set(updates).where(eq(workspaceMemories.id, row.id)).returning().get()
    return c.json(toDto(updated))
  })

  app.delete('/api/memories/:id', c => {
    const user = c.get('user')
    const row = db.select().from(workspaceMemories).where(eq(workspaceMemories.id, c.req.param('id'))).get()
    if (!row) fail(404, 'MEMORY_NOT_FOUND', 'Memory entry not found')
    if (row.channel_id) chat.access(row.channel_id, user.id)
    if (!user.is_admin && row.created_by !== user.id) {
      if (!row.channel_id || chat.channelRow(row.channel_id).created_by !== user.id) {
        fail(403, 'FORBIDDEN', 'Author, channel owner or administrator required')
      }
    }
    db.delete(workspaceMemories).where(eq(workspaceMemories.id, row.id)).run()
    return c.json({ ok: true as const })
  })
}
