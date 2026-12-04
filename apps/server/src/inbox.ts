import { randomUUID } from 'node:crypto'
import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import type { InboxItem, User } from '@chiorim/shared'
import type { App, Services } from './app.js'
import { channelMembers, channels, inboxItems, messages, users } from './db.js'
import type { ChannelRow, Database, InboxItemRow, MessageRow } from './db.js'
import { fail } from './errors.js'
import type { PermissionService } from './permissions.js'
import type { createRealtime } from './realtime.js'

export function createInboxService(
  db: Database,
  realtime: ReturnType<typeof createRealtime>,
  permissions: PermissionService,
) {
  function toDto(row: InboxItemRow): InboxItem {
    const ch = db.select({ name: channels.name, type: channels.type }).from(channels).where(eq(channels.id, row.channel_id)).get()
    const actor = db.select({ display_name: users.display_name }).from(users).where(eq(users.id, row.actor_id)).get()
    return {
      ...row,
      channel_name: ch?.type === 'dm' ? '私聊' : (ch?.name ?? row.channel_id),
      actor_name: actor?.display_name ?? row.actor_id,
    }
  }

  function addItem(input: {
    userId: string
    kind: InboxItem['kind']
    channelId: string
    messageId: string
    actorId: string
    excerpt: string
    allowSelf?: boolean
  }) {
    if (!input.allowSelf && input.userId === input.actorId) return
    const row = db.insert(inboxItems).values({
      id: randomUUID(),
      user_id: input.userId,
      kind: input.kind,
      channel_id: input.channelId,
      message_id: input.messageId,
      actor_id: input.actorId,
      excerpt: input.excerpt.slice(0, 240),
      read_at: null,
      created_at: Date.now(),
    }).returning().get()
    if (input.kind === 'mention' || input.kind === 'approval' || input.kind === 'task' || input.kind === 'reminder') {
      db.update(channelMembers)
        .set({ mention_count: sql`${channelMembers.mention_count} + 1` })
        .where(and(eq(channelMembers.channel_id, input.channelId), eq(channelMembers.user_id, input.userId)))
        .run()
    }
    realtime.direct(input.userId, { type: 'inbox.created', item: toDto(row) })
  }

  function recordForMessage(room: ChannelRow, message: MessageRow, sender: User) {
    const memberIds = db.select({ id: channelMembers.user_id }).from(channelMembers)
      .where(eq(channelMembers.channel_id, room.id)).all().map(r => r.id)
    const humans = db.select().from(users).where(and(eq(users.kind, 'human'), eq(users.disabled, false))).all()
      .filter(u => memberIds.includes(u.id) && u.id !== sender.id && permissions.has(u.id, room, 'view_channel'))

    const notified = new Set<string>()
    const excerpt = message.content.trim().slice(0, 200) || '[附件]'
    const tokens = new Set([...message.content.matchAll(/(?:^|\s)@([a-zA-Z0-9_-]{2,32})/g)].map(m => m[1].toLowerCase()))

    // 1. @all / @here mentions (only if sender has mention_everyone)
    if ((tokens.has('all') || tokens.has('here') || tokens.has('everyone')) && permissions.has(sender.id, room, 'mention_everyone')) {
      const onlyOnline = tokens.has('here') && !tokens.has('all') && !tokens.has('everyone')
      for (const h of humans) {
        if (onlyOnline && !realtime.online(h.id)) continue
        notified.add(h.id)
        addItem({ userId: h.id, kind: 'mention', channelId: room.id, messageId: message.id, actorId: sender.id, excerpt })
      }
    }

    // 2. Direct @username mentions
    for (const h of humans) {
      if (notified.has(h.id)) continue
      if (tokens.has(h.username.toLowerCase())) {
        notified.add(h.id)
        addItem({ userId: h.id, kind: 'mention', channelId: room.id, messageId: message.id, actorId: sender.id, excerpt })
      }
    }

    // 3. Direct quote reply -> notify original author
    if (message.reply_to_id) {
      const quoted = db.select({ author_id: messages.author_id }).from(messages).where(eq(messages.id, message.reply_to_id)).get()
      if (quoted && quoted.author_id !== sender.id && !notified.has(quoted.author_id)) {
        const target = humans.find(h => h.id === quoted.author_id)
        if (target) {
          notified.add(target.id)
          addItem({ userId: target.id, kind: 'reply', channelId: room.id, messageId: message.id, actorId: sender.id, excerpt })
        }
      }
    }

    // 4. Thread reply -> notify thread root author
    if (message.thread_root_id) {
      const root = db.select({ author_id: messages.author_id }).from(messages).where(eq(messages.id, message.thread_root_id)).get()
      if (root && root.author_id !== sender.id && !notified.has(root.author_id)) {
        const target = humans.find(h => h.id === root.author_id)
        if (target) {
          notified.add(target.id)
          addItem({ userId: target.id, kind: 'thread', channelId: room.id, messageId: message.id, actorId: sender.id, excerpt })
        }
      }
    }
  }

  function recordApproval(room: ChannelRow, messageId: string, botId: string, title: string) {
    const memberIds = db.select({ id: channelMembers.user_id }).from(channelMembers)
      .where(eq(channelMembers.channel_id, room.id)).all().map(r => r.id)
    const humans = db.select({ id: users.id }).from(users)
      .where(and(eq(users.kind, 'human'), eq(users.disabled, false))).all()
      .filter(u => memberIds.includes(u.id) && permissions.has(u.id, room, 'view_channel'))
    for (const h of humans) {
      addItem({
        userId: h.id,
        kind: 'approval',
        channelId: room.id,
        messageId,
        actorId: botId,
        excerpt: `⚠️ ${title}`,
      })
    }
  }

  function clearChannelMentions(userId: string, channelId: string) {
    db.update(channelMembers).set({ mention_count: 0 })
      .where(and(eq(channelMembers.channel_id, channelId), eq(channelMembers.user_id, userId))).run()
    db.update(inboxItems).set({ read_at: Date.now() })
      .where(and(eq(inboxItems.user_id, userId), eq(inboxItems.channel_id, channelId), isNull(inboxItems.read_at))).run()
  }

  return { toDto, addItem, recordForMessage, recordApproval, clearChannelMentions }
}

export type InboxService = ReturnType<typeof createInboxService>

export function registerInbox(app: App, { db, inbox, chat }: Services) {
  app.get('/api/inbox', c => {
    const userId = c.get('user').id
    const unreadOnly = c.req.query('unread') === '1'
    const kind = c.req.query('kind')
    const rows = db.select().from(inboxItems)
      .where(and(
        eq(inboxItems.user_id, userId),
        unreadOnly ? isNull(inboxItems.read_at) : undefined,
        kind && ['mention', 'reply', 'thread', 'approval', 'task', 'reminder'].includes(kind) ? eq(inboxItems.kind, kind as InboxItem['kind']) : undefined,
      ))
      .orderBy(desc(inboxItems.created_at))
      .limit(80)
      .all()
    return c.json(rows.map(inbox.toDto))
  })

  app.get('/api/tasks/mine', c => {
    const userId = c.get('user').id
    const visibleBoards = chat.visible(userId).filter(ch => ch.type === 'board')
    if (!visibleBoards.length) return c.json([])
    const boardMap = new Map(visibleBoards.map(ch => [ch.id, ch.name]))
    const rows = db.select().from(messages)
      .where(and(eq(messages.assignee_user_id, userId), isNull(messages.thread_root_id)))
      .orderBy(desc(messages.updated_at))
      .all()
      .filter(row => boardMap.has(row.channel_id))
    const prioOrder = { p0: 0, p1: 1, p2: 2 } as Record<string, number>
    const stageOrder = { doing: 0, review: 1, todo: 2, done: 3 } as Record<string, number>
    rows.sort((a, b) => {
      const sa = stageOrder[a.board_stage ?? (a.board_status === 'done' ? 'done' : 'todo')] ?? 2
      const sb = stageOrder[b.board_stage ?? (b.board_status === 'done' ? 'done' : 'todo')] ?? 2
      if (sa !== sb) return sa - sb
      const pa = a.board_priority ? (prioOrder[a.board_priority] ?? 3) : 3
      const pb = b.board_priority ? (prioOrder[b.board_priority] ?? 3) : 3
      if (pa !== pb) return pa - pb
      return b.updated_at - a.updated_at
    })
    return c.json(rows.map(row => ({ ...chat.dto(row), channel_name: boardMap.get(row.channel_id) ?? '' })))
  })

  app.post('/api/inbox/:id/read', c => {
    const userId = c.get('user').id
    const updated = db.update(inboxItems).set({ read_at: Date.now() })
      .where(and(eq(inboxItems.id, c.req.param('id')), eq(inboxItems.user_id, userId)))
      .returning().get()
    if (!updated) fail(404, 'INBOX_NOT_FOUND', 'Inbox item not found')
    return c.json(inbox.toDto(updated))
  })

  app.post('/api/inbox/read-all', c => {
    const userId = c.get('user').id
    const now = Date.now()
    db.transaction(() => {
      db.update(inboxItems).set({ read_at: now }).where(and(eq(inboxItems.user_id, userId), isNull(inboxItems.read_at))).run()
      db.update(channelMembers).set({ mention_count: 0 }).where(eq(channelMembers.user_id, userId)).run()
    })
    return c.json({ ok: true as const })
  })
}
