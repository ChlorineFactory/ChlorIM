import { and, desc, eq, gte, inArray, lte, or, sql } from 'drizzle-orm'
import { bookmarkCreateSchema, searchQuerySchema } from '@chiorim/shared'
import type { App, Services } from './app.js'
import { bookmarks, channels, messages, users } from './db.js'
import { body, fail, parse } from './errors.js'

function buildFtsQuery(raw: string): string | null {
  const tokens = raw.trim().split(/\s+/).map(t => t.replace(/["'*^():-]/g, '').trim()).filter(Boolean)
  if (!tokens.length) return null
  // Use FTS5 prefix queries for word tokens (Latin/digits/CJK); LIKE is also combined for CJK substring safety.
  return tokens.map(t => `"${t}"*`).join(' AND ')
}

function buildSnippet(content: string, query: string): string {
  const clean = content.replace(/\s+/g, ' ').trim()
  if (!query.trim()) return clean.slice(0, 180)
  const lower = clean.toLowerCase()
  const idx = lower.indexOf(query.trim().toLowerCase())
  if (idx < 0) return clean.slice(0, 180)
  const start = Math.max(0, idx - 40)
  const end = Math.min(clean.length, idx + query.length + 80)
  return (start > 0 ? '…' : '') + clean.slice(start, end) + (end < clean.length ? '…' : '')
}

export function registerDiscovery(app: App, { chat, db, sqlite }: Services) {
  function accessMessage(id: string, userId: string) {
    const message = chat.messageRow(id)
    chat.access(message.channel_id, userId)
    return message
  }

  app.get('/api/search', c => {
    const input = parse(searchQuerySchema, c.req.query())
    const userId = c.get('user').id
    if (input.channel_id) chat.access(input.channel_id, userId)
    const allowedIds = new Set(chat.visible(userId).map(r => r.id))

    let authorId = input.author_id
    if (!authorId && input.from) {
      const target = db.select({ id: users.id }).from(users)
        .where(eq(users.username, input.from.replace(/^@/, '').toLowerCase())).get()
      if (!target) return c.json([])
      authorId = target.id
    }

    let ftsIds: string[] = []
    if (input.q) {
      const ftsQuery = buildFtsQuery(input.q)
      if (ftsQuery) {
        try {
          const matched = sqlite.prepare('SELECT message_id FROM messages_fts WHERE messages_fts MATCH ? LIMIT 400').all(ftsQuery) as Array<{ message_id: string }>
          ftsIds = matched.map(r => r.message_id)
        } catch {
          ftsIds = []
        }
      }
    }

    const queryLike = '%' + input.q.replace(/[\\%_]/g, '\\$&') + '%'
    const textFilter = input.q
      ? (ftsIds.length
          ? or(inArray(messages.id, ftsIds), sql`${messages.content} LIKE ${queryLike} ESCAPE '\\'`)
          : sql`${messages.content} LIKE ${queryLike} ESCAPE '\\'`)
      : undefined

    const hasAttachments = sql`exists(select 1 from json_each(${messages.blocks_json}) as b where json_extract(b.value, '$.type') = 'attachment')`
    const hasFilter = input.has === 'image'
      ? sql`exists(select 1 from json_each(${messages.blocks_json}) as b where json_extract(b.value, '$.type') = 'attachment' and json_extract(b.value, '$.mime') LIKE 'image/%')`
      : input.has === 'audio'
        ? sql`exists(select 1 from json_each(${messages.blocks_json}) as b where json_extract(b.value, '$.type') = 'attachment' and json_extract(b.value, '$.mime') LIKE 'audio/%')`
        : input.has === 'video'
          ? sql`exists(select 1 from json_each(${messages.blocks_json}) as b where json_extract(b.value, '$.type') = 'attachment' and json_extract(b.value, '$.mime') LIKE 'video/%')`
          : input.has === 'file'
            ? sql`exists(select 1 from json_each(${messages.blocks_json}) as b where json_extract(b.value, '$.type') = 'attachment' and json_extract(b.value, '$.mime') NOT LIKE 'image/%' and json_extract(b.value, '$.mime') NOT LIKE 'audio/%' and json_extract(b.value, '$.mime') NOT LIKE 'video/%')`
            : input.has === 'link'
              ? sql`(${messages.content} LIKE '%http://%' OR ${messages.content} LIKE '%https://%')`
              : undefined

    const rows = db.select({ message: messages, channel_name: channels.name, channel_type: channels.type })
      .from(messages).innerJoin(channels, eq(channels.id, messages.channel_id))
      .where(and(
        textFilter,
        input.channel_id ? eq(channels.id, input.channel_id) : undefined,
        authorId ? eq(messages.author_id, authorId) : undefined,
        input.after !== undefined ? gte(messages.created_at, input.after) : undefined,
        input.before !== undefined ? lte(messages.created_at, input.before) : undefined,
        hasFilter,
        input.has_attachments === undefined ? undefined : input.has_attachments ? hasAttachments : sql`not ${hasAttachments}`,
      ))
      .orderBy(desc(messages.created_at), desc(messages.id))
      .limit(input.limit * 3)
      .all()
      .filter(({ message }) => allowedIds.has(message.channel_id))
      .slice(0, input.limit)

    return c.json(rows.map(({ message, ...channel }) => ({
      ...chat.dto(message),
      ...channel,
      snippet: buildSnippet(message.content, input.q),
    })))
  })

  app.get('/api/channels/:id/files', c => {
    const room = chat.access(c.req.param('id'), c.get('user').id)
    const rows = db.select().from(messages).where(and(eq(messages.channel_id, room.id), sql`
      exists(select 1 from json_each(${messages.blocks_json}) as b where json_extract(b.value, '$.type') = 'attachment')
    `)).orderBy(desc(messages.created_at), desc(messages.id)).all()
    return c.json(rows.flatMap(row => {
      const message = chat.dto(row)
      return message.blocks.flatMap(block => {
        if (block.type !== 'attachment') return []
        const { type: _, ...attachment } = block
        return [{ message_id: row.id, author: message.author, created_at: row.created_at, attachment }]
      })
    }))
  })

  app.get('/api/bookmarks', c => {
    const userId = c.get('user').id
    const allowedIds = new Set(chat.visible(userId).map(r => r.id))
    const rows = db.select({ message: messages, note: bookmarks.note, created_at: bookmarks.created_at })
      .from(bookmarks).innerJoin(messages, eq(messages.id, bookmarks.message_id))
      .where(eq(bookmarks.user_id, userId)).orderBy(desc(bookmarks.created_at), desc(messages.id)).all()
      .filter(({ message }) => allowedIds.has(message.channel_id))
    return c.json(rows.map(({ message, note, created_at }) => ({ message: chat.dto(message), note, created_at })))
  })

  app.post('/api/bookmarks', async c => {
    const input = await body(c, bookmarkCreateSchema)
    const user_id = c.get('user').id
    const message = accessMessage(input.message_id, user_id)
    const values = { ...input, user_id, created_at: Date.now() }
    const row = db.insert(bookmarks).values(values).onConflictDoUpdate({
      target: [bookmarks.user_id, bookmarks.message_id], set: { note: input.note },
    }).returning().get()
    return c.json({ message: chat.dto(message), note: row.note, created_at: row.created_at })
  })

  app.delete('/api/bookmarks/:messageId', c => {
    const id = c.req.param('messageId')
    if (!id) fail(400, 'INVALID_INPUT', 'Message ID is required')
    db.delete(bookmarks).where(and(eq(bookmarks.message_id, id), eq(bookmarks.user_id, c.get('user').id))).run()
    return c.json({ ok: true } as const)
  })
}
