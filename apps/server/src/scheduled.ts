import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, isNull, lte } from 'drizzle-orm'
import { messageReminderCreateSchema, scheduledMessageCreateSchema } from '@chiorim/shared'
import type { MessageReminder, ScheduledMessage } from '@chiorim/shared'
import type { App, Services } from './app.js'
import { channels, messageReminders, messages, scheduledMessages, users } from './db.js'
import type { Database } from './db.js'
import { body, fail } from './errors.js'
import { requireAttachments } from './upload-access.js'
import { publicUser } from './chat.js'
import type { createChat } from './chat.js'
import type { createEngine } from './engine.js'
import type { ImBridgeService } from './im-bridge.js'
import type { InboxService } from './inbox.js'
import type { PushService } from './push.js'

export function createScheduledService(deps: {
  db: Database
  chat: ReturnType<typeof createChat>
  engine: ReturnType<typeof createEngine>
  imBridge: ImBridgeService
  inbox: InboxService
  push: PushService
}) {
  const { db, chat, engine, imBridge, inbox, push } = deps
  let timer: ReturnType<typeof setInterval> | null = null

  function tickNow(now = Date.now()) {
    // 1. Dispatch due scheduled messages
    const dueScheduled = db.select().from(scheduledMessages)
      .where(and(eq(scheduledMessages.status, 'pending'), lte(scheduledMessages.send_at, now)))
      .orderBy(asc(scheduledMessages.send_at))
      .limit(30)
      .all()

    for (const item of dueScheduled) {
      const claimed = db.update(scheduledMessages)
        .set({ status: 'sent' })
        .where(and(eq(scheduledMessages.id, item.id), eq(scheduledMessages.status, 'pending')))
        .returning().get()
      if (!claimed) continue
      try {
        const author = db.select().from(users).where(eq(users.id, item.author_id)).get()
        if (!author || author.disabled) {
          db.update(scheduledMessages).set({ status: 'cancelled' }).where(eq(scheduledMessages.id, item.id)).run()
          continue
        }
        const attachments = item.blocks_json
          .filter((b): b is Extract<typeof b, { type: 'attachment' }> => b.type === 'attachment')
          .map(({ type: _, ...att }) => att)
        const result = chat.send(publicUser(author), item.channel_id, {
          content: item.content,
          thread_root_id: item.thread_root_id,
          attachments: attachments.length ? attachments : undefined,
        })
        engine.trigger(result.row)
        imBridge.onMessage(result.message)
      } catch {
        // Never retry an uncertain delivery. Do not report revoked sends as successful.
        db.update(scheduledMessages).set({ status: 'cancelled' }).where(eq(scheduledMessages.id, item.id)).run()
      }
    }

    // 2. Fire due message reminders
    const dueReminders = db.select().from(messageReminders)
      .where(and(isNull(messageReminders.fired_at), lte(messageReminders.remind_at, now)))
      .orderBy(asc(messageReminders.remind_at))
      .limit(30)
      .all()

    for (const rem of dueReminders) {
      const claimed = db.update(messageReminders)
        .set({ fired_at: now })
        .where(and(eq(messageReminders.id, rem.id), isNull(messageReminders.fired_at)))
        .returning().get()
      if (!claimed) continue
      const msg = db.select().from(messages).where(eq(messages.id, rem.message_id)).get()
      if (!msg) continue
      const excerpt = rem.note
        ? `⏰ 提醒：${rem.note} — ${msg.content.trim().slice(0, 120)}`
        : `⏰ 消息提醒：${msg.content.trim().slice(0, 160) || '[附件]'}`
      const delivered = inbox.addItem({
        userId: rem.user_id,
        kind: 'reminder',
        channelId: rem.channel_id,
        messageId: rem.message_id,
        actorId: rem.user_id,
        excerpt,
        allowSelf: true,
      })
      if (delivered) void push.notifyUsers([rem.user_id], {
        title: '⏰ 消息提醒',
        body: excerpt,
        url: `/?channel=${encodeURIComponent(rem.channel_id)}&message=${encodeURIComponent(rem.message_id)}`,
      })
    }
  }

  function start() {
    if (timer) return
    timer = setInterval(() => tickNow(), 15_000)
    timer.unref?.()
  }

  function stop() {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }

  return { tickNow, start, stop }
}

export type ScheduledService = ReturnType<typeof createScheduledService>

export function registerScheduled(app: App, { db, chat, permissions, scheduled }: Services) {
  app.get('/api/scheduled-messages', c => {
    const userId = c.get('user').id
    const channelId = c.req.query('channel_id')
    const rows = db.select({
      row: scheduledMessages,
      channel_name: channels.name,
      channel_type: channels.type,
    }).from(scheduledMessages)
      .innerJoin(channels, eq(channels.id, scheduledMessages.channel_id))
      .where(and(
        eq(scheduledMessages.author_id, userId),
        inArray(scheduledMessages.channel_id, chat.visible(userId).map(room => room.id)),
        eq(scheduledMessages.status, 'pending'),
        channelId ? eq(scheduledMessages.channel_id, channelId) : undefined,
      ))
      .orderBy(asc(scheduledMessages.send_at))
      .all()
    const list: ScheduledMessage[] = rows.map(({ row, channel_name, channel_type }) => ({
      id: row.id,
      channel_id: row.channel_id,
      channel_name: channel_type === 'dm' ? '私聊' : channel_name,
      thread_root_id: row.thread_root_id,
      author_id: row.author_id,
      content: row.content,
      send_at: row.send_at,
      status: row.status,
      created_at: row.created_at,
    }))
    return c.json(list)
  })

  app.post('/api/scheduled-messages', async c => {
    const input = await body(c, scheduledMessageCreateSchema)
    const user = c.get('user')
    const room = chat.access(input.channel_id, user.id)
    if (room.archived_at) fail(403, 'CHANNEL_ARCHIVED', 'Channel is archived')
    if (!permissions.has(user.id, room, 'send_messages')) fail(403, 'FORBIDDEN', 'Requires send_messages permission')
    if (input.attachments?.length && !permissions.has(user.id, room, 'attach_files')) {
      fail(403, 'FORBIDDEN', 'Requires attach_files permission')
    }
    requireAttachments(db, user.id, input.attachments)
    if (input.send_at <= Date.now() - 1000) fail(400, 'INVALID_TIME', 'Scheduled time must be in the future')
    if (input.thread_root_id) chat.root(room.id, input.thread_root_id)

    const blocks = (input.attachments ?? []).map(att => ({ type: 'attachment' as const, ...att }))
    const row = db.insert(scheduledMessages).values({
      id: randomUUID(),
      channel_id: room.id,
      thread_root_id: input.thread_root_id ?? null,
      author_id: user.id,
      content: input.content,
      blocks_json: blocks,
      send_at: input.send_at,
      status: 'pending',
      created_at: Date.now(),
    }).returning().get()
    const dto: ScheduledMessage = {
      id: row.id,
      channel_id: row.channel_id,
      channel_name: room.type === 'dm' ? '私聊' : room.name,
      thread_root_id: row.thread_root_id,
      author_id: row.author_id,
      content: row.content,
      send_at: row.send_at,
      status: row.status,
      created_at: row.created_at,
    }
    return c.json(dto, 201)
  })

  app.delete('/api/scheduled-messages/:id', c => {
    const userId = c.get('user').id
    const updated = db.update(scheduledMessages)
      .set({ status: 'cancelled' })
      .where(and(eq(scheduledMessages.id, c.req.param('id')), eq(scheduledMessages.author_id, userId), eq(scheduledMessages.status, 'pending')))
      .returning().get()
    if (!updated) fail(404, 'SCHEDULED_NOT_FOUND', 'Pending scheduled message not found')
    return c.json({ ok: true } as const)
  })

  // Flush due jobs on demand (also useful for testing / manual catch-up)
  app.post('/api/scheduled-messages/flush', c => {
    scheduled.tickNow()
    return c.json({ ok: true } as const)
  })

  app.get('/api/reminders', c => {
    const userId = c.get('user').id
    const rows = db.select({
      row: messageReminders,
      channel_name: channels.name,
      channel_type: channels.type,
      msg_content: messages.content,
    }).from(messageReminders)
      .innerJoin(channels, eq(channels.id, messageReminders.channel_id))
      .innerJoin(messages, eq(messages.id, messageReminders.message_id))
      .where(and(eq(messageReminders.user_id, userId), isNull(messageReminders.fired_at),
        inArray(messageReminders.channel_id, chat.visible(userId).map(room => room.id))))
      .orderBy(asc(messageReminders.remind_at))
      .all()
    const list: MessageReminder[] = rows.map(({ row, channel_name, channel_type, msg_content }) => ({
      id: row.id,
      user_id: row.user_id,
      channel_id: row.channel_id,
      channel_name: channel_type === 'dm' ? '私聊' : channel_name,
      message_id: row.message_id,
      note: row.note,
      excerpt: msg_content.trim().slice(0, 140) || '[附件]',
      remind_at: row.remind_at,
      fired_at: row.fired_at,
      created_at: row.created_at,
    }))
    return c.json(list)
  })

  app.post('/api/reminders', async c => {
    const input = await body(c, messageReminderCreateSchema)
    const user = c.get('user')
    const msg = chat.messageRow(input.message_id)
    const room = chat.access(msg.channel_id, user.id)
    if (input.remind_at <= Date.now() - 1000) fail(400, 'INVALID_TIME', 'Reminder time must be in the future')
    const row = db.insert(messageReminders).values({
      id: randomUUID(),
      user_id: user.id,
      channel_id: room.id,
      message_id: msg.id,
      note: input.note,
      remind_at: input.remind_at,
      fired_at: null,
      created_at: Date.now(),
    }).returning().get()
    const dto: MessageReminder = {
      id: row.id,
      user_id: row.user_id,
      channel_id: row.channel_id,
      channel_name: room.type === 'dm' ? '私聊' : room.name,
      message_id: row.message_id,
      note: row.note,
      excerpt: msg.content.trim().slice(0, 140) || '[附件]',
      remind_at: row.remind_at,
      fired_at: row.fired_at,
      created_at: row.created_at,
    }
    return c.json(dto, 201)
  })

  app.delete('/api/reminders/:id', c => {
    const deleted = db.delete(messageReminders)
      .where(and(eq(messageReminders.id, c.req.param('id')), eq(messageReminders.user_id, c.get('user').id)))
      .returning().get()
    if (!deleted) fail(404, 'REMINDER_NOT_FOUND', 'Reminder not found')
    return c.json({ ok: true } as const)
  })
}
