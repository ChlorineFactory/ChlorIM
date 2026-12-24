import { randomUUID } from 'node:crypto'
import { and, eq, inArray, or, sql } from 'drizzle-orm'
import {
  addMembersSchema, channelCreateSchema, channelPatchSchema, channelPreferenceSchema, dmCreateSchema,
  forwardMessageSchema, groupDmCreateSchema, messageMentions, messagePatchSchema,
  pageMessagesSchema, pinCreateSchema, reactionToggleSchema, readAckSchema, respondPromptSchema, sendMessageSchema, steerSubmissionSchema,
  workspaceCreateSchema, workspacePatchSchema,
} from '@chiorim/shared'
import type { ForwardBlock, ReadReceipt, User } from '@chiorim/shared'
import { botSessions, bots, channelMembers, channelPins, channels, messageEdits, messages, reactions, users, workspaces } from './db.js'
import type { ChannelRow, MessageRow } from './db.js'
import { body, fail, parse } from './errors.js'
import { registerDiscovery } from './discovery.js'
import { registerCommands } from './commands.js'
import { registerSessionModels } from './session-models.js'
import type { App, Services } from './app.js'

export function registerChat(app: App, services: Services) {
  const { db, chat, realtime, engine, push, imBridge, permissions, inbox } = services
  registerDiscovery(app, services)
  registerCommands(app, services)
  registerSessionModels(app, services)

  function manageMessage(user: User, messageId: string) {
    const row = chat.messageRow(messageId)
    const room = chat.access(row.channel_id, user.id)
    if (!user.is_admin && row.author_id !== user.id && !permissions.has(user.id, room, 'manage_messages')) {
      fail(403, 'FORBIDDEN', 'Message author or administrator required')
    }
    return row
  }

  function requireBinding(user: User, hostBotId?: string | null) {
    if (user.is_admin) return
    const host = hostBotId ? db.select().from(bots).where(eq(bots.user_id, hostBotId)).get() : null
    if (host?.mode !== 'bridge' || host.owner_id !== user.id) {
      fail(403, 'DEVICE_OWNER_REQUIRED', '绑定执行目录需要管理员或对应远程设备所有者权限。')
    }
  }

  function checkChannelBinding(user: User, workspaceId?: string | null, workDir?: string | null) {
    if (user.is_admin) return
    const project = workspaceId ? chat.workspaceRow(workspaceId) : null
    if (workDir || project?.work_dir || project?.host_bot_id) requireBinding(user, project?.host_bot_id)
  }

  function resolveHostMeta(hostBotId?: string | null, hostName?: string | null) {
    if (!hostBotId) return { host_bot_id: null, host_name: hostName ?? null }
    const bot = db.select({ bot: bots, user: users }).from(bots)
      .innerJoin(users, eq(bots.user_id, users.id))
      .where(eq(bots.user_id, hostBotId)).get()
    if (!bot || bot.user.disabled || (bot.bot.mode !== 'bridge' && bot.bot.mode !== 'local')) fail(400, 'INVALID_HOST_BOT', 'Selected device must be an Agent bot')
    const live = realtime.runtime(hostBotId)
    return {
      host_bot_id: hostBotId,
      host_name: hostName ?? live?.hostname ?? bot.bot.runtime_meta_json?.hostname ?? bot.user.display_name,
    }
  }

  app.get('/api/workspaces', c => c.json(chat.listWorkspaces()))
  app.post('/api/workspaces', async c => {
    const { create_default_channel, host_bot_id, host_name, ...rest } = await body(c, workspaceCreateSchema)
    const userId = c.get('user').id
    if (rest.work_dir || host_bot_id) requireBinding(c.get('user'), host_bot_id)
    const host = resolveHostMeta(host_bot_id, host_name)
    const { workspace, defaultChannel } = db.transaction(() => {
      const workspace = chat.createWorkspace(userId, { ...rest, ...host })
      const defaultChannel = create_default_channel
        ? chat.createChannel(userId, { type: 'public', name: 'general', workspace_id: workspace.id }, [])
        : undefined
      return { workspace, defaultChannel }
    })
    realtime.publish({ type: 'workspace.updated', workspace })
    if (defaultChannel) chat.notifyChannel(defaultChannel.id)
    return c.json(workspace, 201)
  })
  app.patch('/api/workspaces/:id', async c => {
    const patch = await body(c, workspacePatchSchema)
    const user = c.get('user')
    const current = chat.workspaceRow(c.req.param('id'))
    if (!user.is_admin && current.created_by !== user.id) fail(403, 'FORBIDDEN', 'Workspace owner or administrator required')
    if ((patch.host_bot_id !== undefined && patch.host_bot_id !== current.host_bot_id)
      || (patch.work_dir !== undefined && patch.work_dir !== current.work_dir)) {
      const host = patch.host_bot_id === undefined ? current.host_bot_id : patch.host_bot_id
      const directory = patch.work_dir === undefined ? current.work_dir : patch.work_dir
      if (!host && !directory && current.host_bot_id && db.select({ id: channels.id }).from(channels)
        .where(and(eq(channels.workspace_id, current.id), sql`${channels.work_dir} IS NOT NULL`)).get()) {
        fail(409, 'DEVICE_IN_USE', '请先清除频道的独立执行目录，再解除设备绑定。')
      }
      if (host || directory) requireBinding(user, host)
    }
    const nextPatch = { ...patch }
    if (patch.host_bot_id !== undefined) {
      Object.assign(nextPatch, resolveHostMeta(patch.host_bot_id, patch.host_name))
    }
    const updated = Object.keys(nextPatch).length
      ? db.update(workspaces).set(nextPatch).where(eq(workspaces.id, current.id)).returning().get()
      : current
    realtime.publish({ type: 'workspace.updated', workspace: updated })
    for (const room of db.select({ id: channels.id }).from(channels).where(eq(channels.workspace_id, updated.id)).all()) {
      chat.notifyChannel(room.id)
    }
    return c.json(updated)
  })
  app.delete('/api/workspaces/:id', c => {
    const user = c.get('user')
    const current = chat.workspaceRow(c.req.param('id'))
    if (!user.is_admin && current.created_by !== user.id) fail(403, 'FORBIDDEN', 'Workspace owner or administrator required')
    const rooms = db.select({ id: channels.id }).from(channels).where(eq(channels.workspace_id, current.id)).all()
    const audiences = rooms.map(room => ({ id: room.id, members: chat.memberIds(room.id) }))
    removeChannels(rooms.map(room => room.id))
    db.delete(workspaces).where(eq(workspaces.id, current.id)).run()
    for (const room of audiences) {
      for (const id of room.members) realtime.direct(id, { type: 'channel.removed', channel_id: room.id })
    }
    realtime.publish({ type: 'workspace.removed', workspace_id: current.id })
    return c.json({ ok: true } as const)
  })

  app.get('/api/channels', c => {
    const id = c.get('user').id
    return c.json(chat.visible(id).map(channel => chat.channelDto(channel, id)))
  })
  app.post('/api/channels', async c => {
    const { member_ids, ...input } = await body(c, channelCreateSchema)
    const id = c.get('user').id
    checkChannelBinding(c.get('user'), input.workspace_id || chat.defaultWorkspaceId(), input.work_dir)
    const row = chat.createChannel(id, input, member_ids)
    chat.notifyChannel(row.id)
    return c.json(chat.channelDto(row, id), 201)
  })
  app.post('/api/channels/dm', async c => {
    const input = await body(c, dmCreateSchema)
    const id = c.get('user').id
    const row = chat.dm(id, input.target_user_id)
    chat.notifyChannel(row.id)
    return c.json(chat.channelDto(row, id))
  })
  app.post('/api/channels/group-dm', async c => {
    const input = await body(c, groupDmCreateSchema)
    const id = c.get('user').id
    const row = chat.groupDm(id, input.member_ids, input.name)
    chat.notifyChannel(row.id)
    return c.json(chat.channelDto(row, id), 201)
  })
  app.patch('/api/channels/:id', async c => {
    const { pinned_message_id, archived, ...patch } = await body(c, channelPatchSchema)
    const user = c.get('user')
    const room = chat.manageChannel(c.req.param('id'), user)
    if ((patch.workspace_id !== undefined && patch.workspace_id !== room.workspace_id)
      || (patch.work_dir !== undefined && patch.work_dir !== room.work_dir)) {
      checkChannelBinding(user, patch.workspace_id === undefined ? room.workspace_id : patch.workspace_id,
        patch.work_dir === undefined ? room.work_dir : patch.work_dir)
    }
    const nextPatch: Record<string, unknown> = { ...patch }
    if (archived !== undefined) nextPatch.archived_at = archived ? Date.now() : null
    const updated = db.transaction(() => {
      if (patch.workspace_id) chat.workspaceRow(patch.workspace_id)
      if (Object.keys(nextPatch).length) db.update(channels).set(nextPatch).where(eq(channels.id, room.id)).run()
      if (pinned_message_id === null) {
        db.delete(channelPins).where(eq(channelPins.channel_id, room.id)).run()
        return chat.refreshPins(room.id)!
      }
      if (pinned_message_id) return chat.addPin(room.id, pinned_message_id, user.id, true)!
      return chat.channelRow(room.id)
    })
    chat.notifyChannel(room.id)
    return c.json(chat.channelDto(updated, user.id))
  })
  app.delete('/api/channels/:id', c => {
    const room = chat.manageChannel(c.req.param('id'), c.get('user'))
    if (room.type === 'dm') fail(400, 'INVALID_DM', 'A DM cannot be deleted')
    const members = chat.memberIds(room.id)
    removeChannels([room.id])
    for (const id of members) realtime.direct(id, { type: 'channel.removed', channel_id: room.id })
    return c.json({ ok: true } as const)
  })
  app.post('/api/channels/:id/leave', c => {
    const user = c.get('user')
    const room = chat.access(c.req.param('id'), user.id)
    if (room.type === 'dm' || room.created_by === user.id) fail(400, 'INVALID_MEMBER_CHANGE', 'This member cannot leave')
    removeMember(room, user.id)
    return c.json({ ok: true } as const)
  })
  app.patch('/api/channels/:id/preferences', async c => {
    const patch = await body(c, channelPreferenceSchema)
    const userId = c.get('user').id
    const room = chat.access(c.req.param('id'), userId)
    chat.ensureCursor(room.id, userId)
    const dbPatch: Record<string, unknown> = {}
    if (patch.starred !== undefined) dbPatch.starred = patch.starred
    if (patch.notify_level !== undefined) {
      dbPatch.notify_level = patch.notify_level
      dbPatch.muted = patch.notify_level === 'mute'
    } else if (patch.muted !== undefined) {
      dbPatch.muted = patch.muted
      dbPatch.notify_level = patch.muted ? 'mute' : 'all'
    }
    db.update(channelMembers).set(dbPatch).where(and(eq(channelMembers.channel_id, room.id), eq(channelMembers.user_id, userId))).run()
    return c.json(chat.notifyViewer(room, userId))
  })
  app.get('/api/channels/:id/reads', c => {
    const room = chat.access(c.req.param('id'), c.get('user').id)
    const rows = db.select({
      user_id: channelMembers.user_id,
      last_read_message_id: channelMembers.last_read_message_id,
      last_read_at: channelMembers.last_read_at,
    }).from(channelMembers).where(eq(channelMembers.channel_id, room.id)).all()
    return c.json(rows satisfies ReadReceipt[])
  })
  app.post('/api/channels/read-all', c => {
    chat.readAll(c.get('user').id)
    return c.json({ ok: true } as const)
  })

  app.get('/api/channels/:id/pins', c => {
    const room = chat.access(c.req.param('id'), c.get('user').id)
    return c.json(chat.pinRows(room.id).map(row => chat.dto(row.message)))
  })
  app.post('/api/channels/:id/pins', async c => {
    const { message_id } = await body(c, pinCreateSchema)
    const user = c.get('user')
    const room = chat.access(c.req.param('id'), user.id)
    if (!user.is_admin && room.created_by !== user.id && !permissions.has(user.id, room, 'manage_messages')) {
      fail(403, 'FORBIDDEN', 'Requires manage_messages permission to pin messages')
    }
    const updated = db.transaction(() => chat.addPin(room.id, message_id, user.id))!
    chat.notifyChannel(room.id)
    return c.json(chat.channelDto(updated, user.id))
  })
  app.delete('/api/channels/:id/pins/:messageId', c => {
    const user = c.get('user')
    const room = chat.access(c.req.param('id'), user.id)
    if (!user.is_admin && room.created_by !== user.id && !permissions.has(user.id, room, 'manage_messages')) {
      fail(403, 'FORBIDDEN', 'Requires manage_messages permission to unpin messages')
    }
    db.transaction(() => {
      db.delete(channelPins).where(and(eq(channelPins.channel_id, room.id), eq(channelPins.message_id, c.req.param('messageId')))).run()
      chat.refreshPins(room.id)
    })
    chat.notifyChannel(room.id)
    return c.json({ ok: true } as const)
  })
  app.post('/api/channels/:id/members', async c => {
    const ids = await body(c, addMembersSchema)
    const user = c.get('user')
    const row = chat.manageChannel(c.req.param('id'), user)
    if (row.type === 'dm') fail(400, 'INVALID_DM', 'DM membership is fixed')
    chat.addMembers(row.id, ids)
    chat.notifyChannel(row.id)
    return c.json(chat.channelDto(row, user.id))
  })
  app.delete('/api/channels/:id/members/:userId', c => {
    const user = c.get('user')
    const row = chat.manageChannel(c.req.param('id'), user)
    const target = c.req.param('userId')
    if (row.type === 'dm' || row.created_by === target) fail(400, 'INVALID_MEMBER_CHANGE', 'This member cannot be removed')
    if (chat.membership(row.id, target)) removeMember(row, target)
    return c.json({ ok: true } as const)
  })

  app.get('/api/channels/:id/members', c => {
    const room = chat.access(c.req.param('id'), c.get('user').id)
    return c.json(realtime.members(chat.memberIds(room.id)))
  })
  app.get('/api/messages/:id', c => {
    const row = chat.messageRow(c.req.param('id'))
    chat.access(row.channel_id, c.get('user').id)
    return c.json(chat.dto(row))
  })

  app.get('/api/channels/:id/messages', c => {
    const channel = chat.access(c.req.param('id'), c.get('user').id)
    const input = parse(pageMessagesSchema, c.req.query())
    if (input.around) {
      if (input.before) fail(400, 'INVALID_INPUT', 'Use around or before, not both')
      const target = chat.messageInChannel(channel.id, input.around)
      if (input.thread_root_id && target.thread_root_id !== input.thread_root_id) {
        fail(404, 'MESSAGE_NOT_FOUND', 'Message not found in this thread')
      }
      return c.json(chat.around(channel.id, target, input.limit))
    }
    chat.root(channel.id, input.thread_root_id)
    const rows = chat.listMessages(channel.id, input.thread_root_id ?? null, input.limit + 1, input.before)
    const page = rows.slice(0, input.limit)
    return c.json({ messages: page.map(chat.dto), next_before: rows.length > input.limit ? page.at(-1)!.id : null })
  })
  app.post('/api/channels/:id/messages', async c => {
    const input = await body(c, sendMessageSchema)
    const user = c.get('user')
    const result = chat.send(user, c.req.param('id'), input, undefined, user.kind === 'bot' ? engine.botPostHops(user.id) : undefined)
    if (result.row.assignee_bot_id) engine.assignBoardTask(result.row, result.row.assignee_bot_id, user)
    else engine.trigger(result.row)
    imBridge.onMessage(result.message)
    const mentionedNames = messageMentions(result.row.content)
    if (mentionedNames.size) {
      const memberIds = chat.visibleMembers(result.row.channel_id).filter(uid => uid !== user.id)
      const targets = realtime.members(memberIds)
        .filter(m => m.kind === 'human' && mentionedNames.has(m.username.toLowerCase()))
        .map(m => m.id)
      if (targets.length) {
        push.notifyUsers(targets, {
          title: `${user.display_name} 提到了你`,
          body: result.row.content.slice(0, 140),
          url: `/?channel=${encodeURIComponent(result.row.channel_id)}&message=${encodeURIComponent(result.row.id)}`,
          tag: `chlorim-mention-${result.row.id}`,
        })
      }
    }
    return c.json(result.message, 201)
  })
  app.post('/api/channels/:id/read', async c => {
    const input = await body(c, readAckSchema)
    chat.read(c.get('user').id, c.req.param('id'), input.last_read_message_id)
    return c.json({ ok: true } as const)
  })
  app.patch('/api/messages/:id', async c => {
    const patch = await body(c, messagePatchSchema)
    const user = c.get('user')
    const row = chat.messageRow(c.req.param('id'))
    const room = chat.access(row.channel_id, user.id)
    const hasBoardPatch = patch.board_status !== undefined || patch.board_stage !== undefined
      || patch.board_priority !== undefined || patch.board_tags !== undefined
      || patch.assignee_bot_id !== undefined || patch.assignee_user_id !== undefined
    if (hasBoardPatch) chat.validateBoardStatus(room, row.thread_root_id)
    if (patch.content !== undefined) {
      if (!user.is_admin && row.author_id !== user.id) fail(403, 'FORBIDDEN', 'Message author or administrator required')
      if (row.status === 'streaming') fail(409, 'RUN_ACTIVE', 'Abort the run before editing this message')
      if (!patch.content.trim() && !row.blocks_json.some(block => block.type === 'attachment' || block.type === 'sticker' || block.type === 'code_quote')) {
        fail(400, 'INVALID_INPUT', 'A message or attachment is required')
      }
    }
    const dbPatch: Record<string, unknown> = { updated_at: Date.now() }
    if (patch.content !== undefined) dbPatch.content = patch.content
    if (patch.assignee_bot_id !== undefined) dbPatch.assignee_bot_id = patch.assignee_bot_id
    if (patch.assignee_user_id !== undefined) dbPatch.assignee_user_id = patch.assignee_user_id
    if (patch.board_priority !== undefined) dbPatch.board_priority = patch.board_priority
    if (patch.board_tags !== undefined) dbPatch.board_tags_json = patch.board_tags
    if (patch.board_stage !== undefined) {
      dbPatch.board_stage = patch.board_stage
      dbPatch.board_status = patch.board_stage === 'done' ? 'done' : patch.board_stage ? 'open' : null
    } else if (patch.board_status !== undefined) {
      dbPatch.board_status = patch.board_status
      dbPatch.board_stage = patch.board_status === 'done' ? 'done' : patch.board_status === 'open'
        ? (row.board_stage && row.board_stage !== 'done' ? row.board_stage : 'todo')
        : null
    }

    const updated = db.transaction(() => {
      if (patch.content !== undefined && patch.content !== row.content) {
        db.insert(messageEdits).values({
          id: randomUUID(),
          message_id: row.id,
          editor_id: user.id,
          previous_content: row.content,
          edited_at: Date.now(),
        }).run()
      }
      return db.update(messages).set(dbPatch).where(eq(messages.id, row.id)).returning().get()
    })
    if (patch.content !== undefined) chat.syncFts(updated.id, updated.content)
    const message = chat.dto(updated)
    realtime.publish({ type: 'message.updated', message }, row.channel_id)
    if (patch.assignee_bot_id && patch.assignee_bot_id !== row.assignee_bot_id) {
      engine.assignBoardTask(updated, patch.assignee_bot_id, user)
    }
    if (patch.assignee_user_id && patch.assignee_user_id !== row.assignee_user_id && patch.assignee_user_id !== user.id) {
      inbox.addItem({
        userId: patch.assignee_user_id,
        kind: 'task',
        channelId: room.id,
        messageId: updated.id,
        actorId: user.id,
        excerpt: `📌 指派任务给你：${updated.content.trim().slice(0, 140)}`,
      })
    }
    return c.json(message)
  })
  app.delete('/api/messages/:id', c => {
    const row = manageMessage(c.get('user'), c.req.param('id'))
    const affected = db.select().from(messages).where(or(eq(messages.id, row.id), eq(messages.thread_root_id, row.id))).all()
    const ids = affected.map(message => message.id)
    const quotes = db.select({ id: messages.id }).from(messages).where(inArray(messages.reply_to_id, ids)).all().map(message => message.id)
    engine.cancelMessages(new Set(ids))
    db.transaction(() => {
      db.delete(messages).where(eq(messages.id, row.id)).run()
      if (!row.thread_root_id) db.delete(botSessions).where(eq(botSessions.scope_key, `thread:${row.id}`)).run()
    })
    chat.deleteFts(ids)
    notifyDeleted(affected, quotes)
    return c.json({ ok: true } as const)
  })
  app.post('/api/messages/:id/abort', c => {
    const user = c.get('user')
    engine.abort(user.id, user.is_admin, c.req.param('id'))
    return c.json({ ok: true } as const)
  })

  app.post('/api/messages/:id/regenerate', c => c.json(engine.regenerate(c.get('user'), c.req.param('id'))))

  app.post('/api/messages/:id/steer', async c => {
    const input = await body(c, steerSubmissionSchema)
    return c.json(await engine.steer(c.get('user'), c.req.param('id'), input))
  })

  app.post('/api/messages/:id/respond', async c => {
    const input = await body(c, respondPromptSchema)
    return c.json(engine.respond(c.get('user'), c.req.param('id'), input))
  })

  app.post('/api/messages/forward', async c => {
    const input = await body(c, forwardMessageSchema)
    const user = c.get('user')
    const target = chat.access(input.target_channel_id, user.id)
    permissions.requirePerm(user.id, target, 'send_messages', '你没有权限在目标频道发送消息')
    chat.ensureCursor(target.id, user.id)

    const sourceRows = input.message_ids.map(id => {
      const row = chat.messageRow(id)
      const srcRoom = chat.access(row.channel_id, user.id)
      return { row, srcRoom, dto: chat.dto(row) }
    }).sort((a, b) => a.row.id.localeCompare(b.row.id))

    const createdMessages = []
    if (input.mode === 'merged' || sourceRows.length > 1 && input.mode !== 'single') {
      const firstRoomName = sourceRows[0].srcRoom.type === 'dm' ? '私聊' : `#${sourceRows[0].srcRoom.name}`
      const block: ForwardBlock = {
        type: 'forward',
        title: `来自 ${firstRoomName} 的 ${sourceRows.length} 条聊天记录`,
        items: sourceRows.map(({ row, srcRoom, dto }) => ({
          message_id: row.id,
          channel_id: srcRoom.id,
          channel_name: srcRoom.type === 'dm' ? '私聊' : srcRoom.name,
          author_name: dto.webhook_name ?? dto.author.display_name,
          content: row.content.slice(0, 4000) || '[附件]',
          created_at: row.created_at,
        })),
      }
      const inserted = chat.insert({
        channel_id: target.id,
        author_id: user.id,
        content: input.note?.trim() ?? '',
        blocks_json: [block],
      })
      const msg = chat.created(inserted)
      engine.trigger(inserted)
      imBridge.onMessage(msg)
      createdMessages.push(msg)
    } else {
      for (const { row, srcRoom, dto } of sourceRows) {
        const block: ForwardBlock = {
          type: 'forward',
          title: `转发自 ${srcRoom.type === 'dm' ? '私聊' : '#' + srcRoom.name}`,
          items: [{
            message_id: row.id,
            channel_id: srcRoom.id,
            channel_name: srcRoom.type === 'dm' ? '私聊' : srcRoom.name,
            author_name: dto.webhook_name ?? dto.author.display_name,
            content: row.content.slice(0, 4000) || '[附件]',
            created_at: row.created_at,
          }],
        }
        const inserted = chat.insert({
          channel_id: target.id,
          author_id: user.id,
          content: input.note?.trim() ?? '',
          blocks_json: [block],
        })
        const msg = chat.created(inserted)
        engine.trigger(inserted)
        imBridge.onMessage(msg)
        createdMessages.push(msg)
      }
    }
    return c.json(createdMessages, 201)
  })

  app.post('/api/messages/:id/reactions', async c => {
    const { emoji } = await body(c, reactionToggleSchema)
    const row = chat.messageRow(c.req.param('id'))
    const user_id = c.get('user').id
    const room = chat.access(row.channel_id, user_id)
    permissions.requirePerm(user_id, room, 'add_reactions', '你没有权限在此频道添加表情回应')
    const summary = db.transaction(() => {
      const deleted = db.delete(reactions).where(and(eq(reactions.message_id, row.id), eq(reactions.user_id, user_id), eq(reactions.emoji, emoji))).run()
      if (!deleted.changes) db.insert(reactions).values({ message_id: row.id, user_id, emoji, created_at: Date.now() }).run()
      return chat.reactionSummary(row.id)
    }, { behavior: 'immediate' })
    realtime.publish({ type: 'message.reactions', channel_id: row.channel_id, message_id: row.id, reactions: summary }, row.channel_id)
    return c.json({ reactions: summary })
  })

  function removeMember(room: ChannelRow, target: string) {
    engine.cancelBot(target, room.id)
    db.delete(channelMembers).where(and(eq(channelMembers.channel_id, room.id), eq(channelMembers.user_id, target))).run()
    realtime.direct(target, { type: 'channel.removed', channel_id: room.id })
    chat.notifyChannel(room.id)
  }

  function removeChannels(ids: string[]) {
    if (!ids.length) return
    const affected = db.select({ id: messages.id }).from(messages).where(inArray(messages.channel_id, ids)).all()
    engine.cancelMessages(new Set(affected.map(row => row.id)))
    db.transaction(() => {
      db.delete(botSessions).where(or(inArray(botSessions.scope_key, ids.map(id => `channel:${id}`)), sql`
        ${botSessions.scope_key} IN (SELECT 'thread:' || id FROM messages
          WHERE ${inArray(sql`channel_id`, ids)} AND thread_root_id IS NULL)
      `)).run()
      db.delete(channels).where(inArray(channels.id, ids)).run()
    })
  }

  function notifyDeleted(rows: MessageRow[], quotes: string[] = []) {
    const removed = new Set(rows.map(row => row.id))
    const roots = new Map<string, string>()
    const rooms = new Set<string>()
    for (const row of rows) {
      realtime.publish({ type: 'message.deleted', channel_id: row.channel_id, message_id: row.id }, row.channel_id)
      if (row.thread_root_id && !removed.has(row.thread_root_id)) roots.set(row.thread_root_id, row.channel_id)
      rooms.add(row.channel_id)
    }
    for (const id of quotes) if (!removed.has(id) && !roots.has(id)) {
      const row = db.select().from(messages).where(eq(messages.id, id)).get()
      if (row) roots.set(id, row.channel_id)
    }
    for (const [id, channelId] of roots) realtime.publish({ type: 'message.updated', message: chat.dto(chat.messageRow(id)) }, channelId)
    for (const channelId of rooms) {
      chat.refreshPins(channelId)
      chat.notifyChannel(channelId)
    }
  }

  return { notifyDeleted, removeChannels }
}
