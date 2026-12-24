import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { expect, test, vi } from 'vitest'
import type { BotWriteResponse, Channel, InboxItem, Message, Provider, Workspace } from '@chiorim/shared'
import { cleanup, client, harness, socket } from './support.js'

test('private files, Range requests, inbox and reminders follow live access, including after leaving', async () => {
  const h = await harness()
  const owner = await h.person('owner')
  const guest = await h.person('guest', await h.invite(owner.token))
  const room = await h.api<Channel>('POST', '/api/channels', owner.token, {
    type: 'private', name: 'Plans', member_ids: [guest.user.id],
  }, 201)
  const path = '/api/channels/' + room.id
  const file = await h.upload(owner.token, 'picture.png', 'fixture', 'image/png')
  const range = () => h.raw('GET', file.url, guest.token, undefined, { Range: 'bytes=1-3' })
  expect((await range()).status).toBe(404)
  const source = await h.api<Message>('POST', path + '/messages', owner.token, {
    content: '@guest planning', attachments: [file],
  }, 201)
  expect(await (await range()).text()).toBe('ixt')
  expect((await h.raw('HEAD', file.url, guest.token)).headers.get('content-length')).toBe('7')
  const inbox = await h.api<InboxItem[]>('GET', '/api/inbox', guest.token)
  const mention = inbox.find(item => item.message_id === source.id)!
  expect(mention.kind).toBe('mention')
  await h.api('POST', '/api/reminders', guest.token, { message_id: source.id, remind_at: Date.now() + 60_000 }, 201)
  await h.api('POST', '/api/scheduled-messages', guest.token, { channel_id: room.id, content: 'later', send_at: Date.now() + 60_000 }, 201)
  const ws = client(h.wsUrl, guest.token)
  await vi.waitFor(() => expect(ws.events[0]?.type).toBe('ready'))
  await h.api('POST', path + '/leave', guest.token)
  expect((await range()).status).toBe(404)
  await h.api('GET', file.url, guest.token, undefined, 404)
  await h.api('POST', '/api/inbox/' + mention.id + '/read', guest.token, undefined, 404)
  for (const name of ['inbox', 'reminders', 'scheduled-messages']) expect(await h.api('GET', '/api/' + name, guest.token)).toEqual([])
  h.sqlite.exec('UPDATE message_reminders SET remind_at=1; UPDATE scheduled_messages SET send_at=1')
  await h.api('POST', '/api/scheduled-messages/flush', owner.token)
  await h.api('POST', path + '/messages', owner.token, { content: 'later message' }, 201)
  ws.ws.send(JSON.stringify({ type: 'ping' }))
  await vi.waitFor(() => expect(ws.events.some(e => e.type === 'pong')).toBe(true))
  expect(ws.events.some(e => e.type === 'inbox.created' || e.type === 'message.created')).toBe(false)
  expect(h.sqlite.prepare('SELECT status FROM scheduled_messages').get()).toEqual({ status: 'cancelled' })
  expect(await (await h.raw('GET', file.url, owner.token)).text()).toBe('fixture')
})

test('only owners publish uploaded files; real sharing and removal change access immediately', async () => {
  const h = await harness()
  const owner = await h.person('owner')
  const guest = await h.person('guest', await h.invite(owner.token))
  const room = await h.general(guest.token)
  const path = '/api/channels/' + room.id + '/messages'
  const file = await h.upload(owner.token, 'photo.png', 'picture', 'image/png')
  const sticker = { name: 'Party', url: file.url, mime: file.mime }
  await h.api('POST', path, guest.token, { content: '', attachments: [file] }, 400)
  await h.api('POST', path, owner.token, { content: '', attachments: [{ ...file, size: 1 }] }, 400)
  await h.api('POST', '/api/stickers', guest.token, sticker, 400)
  await h.api('PATCH', '/api/users/me', guest.token, { avatar_url: file.url }, 400)
  await h.api('POST', '/api/scheduled-messages', guest.token, {
    channel_id: room.id, attachments: [file], content: 'test', send_at: Date.now() + 60_000,
  }, 400)
  const message = await h.api<Message>('POST', path, owner.token, { content: '', attachments: [file] }, 201)
  expect(await (await h.raw('GET', file.url, guest.token)).text()).toBe('picture')
  await h.api('DELETE', '/api/messages/' + message.id, owner.token)
  await h.api('GET', file.url, guest.token, undefined, 404)
  await h.api('PATCH', '/api/users/me', owner.token, { avatar_url: file.url })
  expect(await (await h.raw('GET', file.url, guest.token)).text()).toBe('picture')
  await h.api('PATCH', '/api/users/me', owner.token, { avatar_url: null })
  await h.api('GET', file.url, guest.token, undefined, 404)
  await h.api('POST', '/api/stickers', owner.token, sticker, 201)
  expect(await (await h.raw('GET', file.url, guest.token)).text()).toBe('picture')
})

test('a saved Provider key stays bound to the original endpoint unless explicitly replaced or removed', async () => {
  const h = await harness()
  const { token } = await h.person('admin')
  const original = 'https://example.invalid/v1'
  const provider = await h.api<Provider>('POST', '/api/providers', token, {
    name: 'Fixture', type: 'openai_compat', base_url: original, api_key: 'fixture-provider-key',
  }, 201)
  const path = '/api/providers/' + provider.id
  await h.api('PATCH', path, token, { base_url: original + '/' })
  const patch = { base_url: 'https://other.invalid/v1' }
  await h.api('PATCH', path, token, patch, 400)
  await h.api('PATCH', path, token, { type: 'anthropic' }, 400)
  const stored = await h.api<Provider[]>('GET', '/api/providers', token)
  expect(stored[0]).toMatchObject({ base_url: original + '/', has_api_key: true })
  expect(JSON.stringify(stored)).not.toContain('fixture-provider-key')
  expect(await h.api('PATCH', path, token, { ...patch, api_key: '' })).toMatchObject({ has_api_key: false })
})

test('workspace binding is privileged; remote roots never open a local terminal and revoked sessions lose live terminals', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chiorim-terminal-access-'))
  cleanup(() => rmSync(root, { recursive: true, force: true }))
  const h = await harness({ localAgent: { enabled: true, allowedRoots: [root] } })
  const owner = await h.person('owner')
  const guest = await h.person('guest', await h.invite(owner.token))
  const bot = await h.api<BotWriteResponse>('POST', '/api/bots', owner.token, {
    mode: 'bridge', driver_hint: 'pi', username: 'worker', display_name: 'Worker',
  }, 201)
  const payload = { name: 'workspace', work_dir: root }
  await h.api('POST', '/api/workspaces', guest.token, payload, 403)
  await h.api('POST', '/api/workspaces', guest.token, { ...payload, host_bot_id: bot.user_id }, 403)
  await h.api('GET', '/api/bridges/' + bot.user_id + '/fs', guest.token, undefined, 403)
  await h.api('GET', '/api/host/fs', guest.token, undefined, 403)
  await h.api('GET', '/api/local-agents/status', guest.token, undefined, 403)
  const project = await h.api<Workspace>('POST', '/api/workspaces', owner.token, { ...payload, host_bot_id: bot.user_id }, 201)
  const room = (await h.api<Channel[]>('GET', '/api/channels', owner.token)).find(row => row.workspace_id === project.id)!
  await h.api('DELETE', '/api/bots/' + bot.user_id + '?purge=true', owner.token, undefined, 409)
  await h.api('POST', '/api/channels', guest.token, { type: 'private', name: 'denied', workspace_id: project.id }, 403)
  const terminal = () => socket(h.wsUrl + '/ws/terminal?channel_id=' + room.id + '&token=' + owner.token)
  const [error] = await once(terminal(), 'error')
  expect(String(error)).toContain('403')
  await h.api('PATCH', '/api/workspaces/' + project.id, owner.token, { host_bot_id: null })
  const live = terminal()
  await once(live, 'message')
  const closed = once(live, 'close')
  await h.api('POST', '/api/auth/logout', owner.token)
  live.send(JSON.stringify({ type: 'ping' }))
  expect((await closed)[0]).toBe(4001)
})

test('temporary channel access never becomes a permanent membership by sending, reading or saving preferences', async () => {
  const h = await harness()
  const owner = await h.person('owner')
  const guest = await h.person('guest', await h.invite(owner.token))
  const room = await h.api<Channel>('POST', '/api/channels', owner.token, { type: 'private', name: 'Temporary' }, 201)
  const api = '/api/channels/' + room.id
  const grant = api + '/permissions/user/' + guest.user.id
  const file = await h.upload(owner.token, 'shared.txt')
  await h.api('POST', api + '/messages', owner.token, { content: '', attachments: [file] }, 201)
  await h.api('PUT', grant, owner.token, { allow: ['view_channel'], deny: [] })
  await h.api('PATCH', api + '/preferences', guest.token, { starred: true })
  const sent = await h.api<Message>('POST', api + '/messages', guest.token, { content: 'temporary' }, 201)
  await h.api('POST', api + '/read', guest.token, { last_read_message_id: sent.id })
  expect(await (await h.raw('GET', file.url, guest.token)).text()).toBe('file')
  await h.api('DELETE', grant, owner.token)
  await h.api('GET', api + '/messages', guest.token, undefined, 404)
  await h.api('GET', file.url, guest.token, undefined, 404)
  await h.api('POST', api + '/members', owner.token, { user_ids: [guest.user.id] })
  expect(await (await h.raw('GET', file.url, guest.token)).text()).toBe('file')
})
