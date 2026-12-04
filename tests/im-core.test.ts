import { expect, test, vi } from 'vitest'
import type {
  BotWriteResponse, Channel, InboxItem, Invite, Member, Message, MessagePage, Provider, ReadReceipt, Role, SearchHit,
} from '@chiorim/shared'
import { client, harness, upstream } from './support.js'

test('enforces Discord-style Roles, role-scoped invites, 3-state channel visibility/send overwrites, archive & slow mode', async () => {
  let botCalled = 0
  const base = await upstream((_req, res) => {
    botCalled += 1
    res.setHeader('Content-Type', 'text/event-stream')
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Bot reply' } }] })}\n\n`)
    res.write('data: [DONE]\n\n')
    res.end()
  })

  const h = await harness()
  const admin = await h.person('dc_admin')
  const general = await h.general(admin.token)

  // 1. Create a Role with custom color and bind it to an Invite
  const coreDev = await h.api<Role>('POST', '/api/roles', admin.token, {
    name: 'Core Dev',
    color: '#58a6ff',
    position: 20,
    permissions: ['view_channel', 'send_messages', 'attach_files', 'add_reactions', 'use_workbench', 'git_write'],
  }, 201)
  const devInvite = await h.api<Invite>('POST', '/api/invites', admin.token, {
    max_uses: 2, role_ids: [coreDev.id],
  }, 201)
  expect(devInvite.role_ids).toEqual([coreDev.id])

  const alice = await h.person('alice_dev', devInvite.code)
  const bobCode = await h.invite(admin.token)
  const bob = await h.person('bob_guest', bobCode)

  const usersList = await h.api<Member[]>('GET', '/api/users', admin.token)
  const aliceMember = usersList.find(m => m.id === alice.user.id)
  expect(aliceMember?.roles?.some(r => r.id === coreDev.id && r.color === '#58a6ff')).toBe(true)

  // 2. Discord channel visibility: hide #secret-arch from @everyone, allow Core Dev
  const secretRoom = await h.api<Channel>('POST', '/api/channels', admin.token, {
    type: 'public', name: 'secret-arch', topic: 'Architecture',
  }, 201)
  await h.api('PUT', `/api/channels/${secretRoom.id}/permissions/role/everyone`, admin.token, {
    allow: [], deny: ['view_channel'],
  })
  await h.api('PUT', `/api/channels/${secretRoom.id}/permissions/role/${coreDev.id}`, admin.token, {
    allow: ['view_channel', 'send_messages'], deny: [],
  })

  // Admin posts a confidential message
  await h.api<Message>('POST', `/api/channels/${secretRoom.id}/messages`, admin.token, { content: 'TOP_SECRET_BLUEPRINT' }, 201)

  // Alice (Core Dev) sees #secret-arch and can post
  const aliceChannels = await h.api<Channel[]>('GET', '/api/channels', alice.token)
  expect(aliceChannels.some(c => c.id === secretRoom.id)).toBe(true)
  await h.api<Message>('POST', `/api/channels/${secretRoom.id}/messages`, alice.token, { content: 'Alice checked blueprint' }, 201)

  // Bob (no Core Dev role) CANNOT see #secret-arch in sidebar, messages, or search!
  const bobChannels = await h.api<Channel[]>('GET', '/api/channels', bob.token)
  expect(bobChannels.some(c => c.id === secretRoom.id)).toBe(false)
  await h.api('GET', `/api/channels/${secretRoom.id}/messages`, bob.token, undefined, 404)
  const bobSearch = await h.api<SearchHit[]>('GET', '/api/search?q=TOP_SECRET_BLUEPRINT', bob.token)
  expect(bobSearch).toHaveLength(0)

  // 3. User-level overwrite overrides role overwrite: mute Alice in #secret-arch while keeping view_channel
  await h.api('PUT', `/api/channels/${secretRoom.id}/permissions/user/${alice.user.id}`, admin.token, {
    allow: [], deny: ['send_messages'],
  })
  await h.api('POST', `/api/channels/${secretRoom.id}/messages`, alice.token, { content: 'Blocked send' }, 403)
  await h.api<MessagePage>('GET', `/api/channels/${secretRoom.id}/messages`, alice.token)

  // 4. Deny trigger_bots for Bob -> Bob can chat in #general, but @bot does not execute
  const provider = await h.api<Provider>('POST', '/api/providers', admin.token, {
    name: 'Mock', type: 'openai_compat', base_url: base + '/v1', api_key: 'k', models: ['m1'],
  }, 201)
  await h.api<BotWriteResponse>('POST', '/api/bots', admin.token, {
    mode: 'provider', username: 'guarded_bot', display_name: 'Guarded Bot', provider_id: provider.id, model: 'm1',
  }, 201)
  await h.api('PUT', `/api/channels/${general.id}/permissions/user/${bob.user.id}`, admin.token, {
    allow: [], deny: ['trigger_bots'],
  })
  await h.api<Message>('POST', `/api/channels/${general.id}/messages`, bob.token, { content: '@guarded_bot hello' }, 201)
  await new Promise(r => setTimeout(r, 150))
  expect(botCalled).toBe(0)

  // 5. Slow mode & channel archive
  await h.api<Channel>('PATCH', `/api/channels/${general.id}`, admin.token, { slow_mode_seconds: 60 })
  await h.api<Message>('POST', `/api/channels/${general.id}/messages`, alice.token, { content: 'First msg' }, 201)
  await h.api('POST', `/api/channels/${general.id}/messages`, alice.token, { content: 'Too fast msg' }, 429)

  const archived = await h.api<Channel>('PATCH', `/api/channels/${secretRoom.id}`, admin.token, { archived: true })
  expect(archived.archived_at).toBeTypeOf('number')
  await h.api('POST', `/api/channels/${secretRoom.id}/messages`, admin.token, { content: 'Cannot post in archived' }, 403)
})

test('supports Inbox mentions/replies, live Read Receipts, merged Forward, Star/Notify prefs & Group DM', async () => {
  const h = await harness()
  const admin = await h.person('im_admin')
  const c1 = await h.invite(admin.token)
  const alice = await h.person('im_alice', c1)
  const c2 = await h.invite(admin.token)
  const bob = await h.person('im_bob', c2)
  const general = await h.general(admin.token)

  const adminLive = client(h.wsUrl, admin.token)
  await vi.waitFor(() => expect(adminLive.events[0]?.type).toBe('ready'))

  // 1. Mention @im_alice -> Inbox entry + mention_count increment
  const m1 = await h.api<Message>('POST', `/api/channels/${general.id}/messages`, admin.token, {
    content: 'Hi @im_alice please check this spec',
  }, 201)
  const m2 = await h.api<Message>('POST', `/api/channels/${general.id}/messages`, bob.token, {
    content: 'Looks solid to me!', reply_to_id: m1.id,
  }, 201)

  const aliceInbox = await h.api<InboxItem[]>('GET', '/api/inbox?unread=1', alice.token)
  expect(aliceInbox.some(item => item.kind === 'mention' && item.message_id === m1.id)).toBe(true)

  const adminInbox = await h.api<InboxItem[]>('GET', '/api/inbox?unread=1', admin.token)
  expect(adminInbox.some(item => item.kind === 'reply' && item.message_id === m2.id)).toBe(true)

  // 2. Read receipt broadcasts read.updated over WebSocket and clears mentions
  await h.api('POST', `/api/channels/${general.id}/read`, alice.token, { last_read_message_id: m2.id })
  await vi.waitFor(() => {
    expect(adminLive.events.some(ev => ev.type === 'read.updated' && ev.user_id === alice.user.id && ev.last_read_message_id === m2.id)).toBe(true)
  })
  const reads = await h.api<ReadReceipt[]>('GET', `/api/channels/${general.id}/reads`, admin.token)
  expect(reads.find(r => r.user_id === alice.user.id)?.last_read_message_id).toBe(m2.id)
  const aliceInboxAfter = await h.api<InboxItem[]>('GET', '/api/inbox?unread=1', alice.token)
  expect(aliceInboxAfter).toHaveLength(0)

  // 3. Star & 3-level notify preferences
  const prefCh = await h.api<Channel>('PATCH', `/api/channels/${general.id}/preferences`, alice.token, {
    starred: true, notify_level: 'mentions',
  })
  expect(prefCh.starred).toBe(true)
  expect(prefCh.notify_level).toBe('mentions')
  expect(prefCh.muted).toBe(false)

  // 4. Quick Group DM + Merged Forward
  const groupDm = await h.api<Channel>('POST', '/api/channels/group-dm', admin.token, {
    member_ids: [alice.user.id, bob.user.id],
  }, 201)
  expect(groupDm.type).toBe('private')
  expect(groupDm.member_count).toBe(3)

  const forwarded = await h.api<Message[]>('POST', '/api/messages/forward', admin.token, {
    message_ids: [m1.id, m2.id],
    target_channel_id: groupDm.id,
    mode: 'merged',
    note: 'Context from #general',
  }, 201)
  expect(forwarded).toHaveLength(1)
  const fwdBlock = forwarded[0].blocks.find(b => b.type === 'forward')
  expect(fwdBlock?.type === 'forward' && fwdBlock.items.length).toBe(2)
})
