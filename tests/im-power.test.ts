import { createECDH } from 'node:crypto'
import { expect, test } from 'vitest'
import type {
  Attachment, AuditLog, Channel, InboxItem, Message, MessageReminder, Role, ScheduledMessage, SearchHit, User,
} from '@chiorim/shared'
import { harness, upstream } from './support.js'

test('supports scheduled messages, message reminders, team audit logs, DND push silencing & FTS5 combined search', async () => {
  const pushHits: Array<{ urgency?: string }> = []
  const pushServer = await upstream((req, res) => {
    pushHits.push({ urgency: req.headers.urgency as string | undefined })
    res.writeHead(201)
    res.end()
  })

  const h = await harness()
  const admin = await h.person('power_admin')
  const alice = await h.person('power_alice', await h.invite(admin.token))
  const general = await h.general(admin.token)

  // 1. Scheduled message: create, cancel one, flush another when due
  const schedKeep = await h.api<ScheduledMessage>('POST', '/api/scheduled-messages', alice.token, {
    channel_id: general.id,
    content: 'Scheduled release announcement',
    send_at: Date.now() + 60_000,
  }, 201)
  const schedCancel = await h.api<ScheduledMessage>('POST', '/api/scheduled-messages', alice.token, {
    channel_id: general.id,
    content: 'Never send this',
    send_at: Date.now() + 120_000,
  }, 201)
  const listedSched = await h.api<ScheduledMessage[]>('GET', `/api/scheduled-messages?channel_id=${general.id}`, alice.token)
  expect(listedSched.length).toBe(2)
  await h.api('DELETE', `/api/scheduled-messages/${schedCancel.id}`, alice.token)

  // Fast-forward send_at into the past and flush
  h.sqlite.prepare('UPDATE scheduled_messages SET send_at = ? WHERE id = ?').run(Date.now() - 1000, schedKeep.id)
  await h.api('POST', '/api/scheduled-messages/flush', alice.token)

  const pageAfterFlush = await h.api<{ messages: Message[] }>('GET', `/api/channels/${general.id}/messages`, admin.token)
  const delivered = pageAfterFlush.messages.find(m => m.content === 'Scheduled release announcement')
  expect(delivered).toBeTruthy()
  expect(pageAfterFlush.messages.some(m => m.content === 'Never send this')).toBe(false)

  // 2. Message reminder: set, fast-forward remind_at, flush -> arrives in Inbox
  const rem = await h.api<MessageReminder>('POST', '/api/reminders', admin.token, {
    message_id: delivered!.id,
    remind_at: Date.now() + 60_000,
    note: 'Follow up with QA',
  }, 201)
  const pendingRems = await h.api<MessageReminder[]>('GET', '/api/reminders', admin.token)
  expect(pendingRems.some(r => r.id === rem.id)).toBe(true)

  h.sqlite.prepare('UPDATE message_reminders SET remind_at = ? WHERE id = ?').run(Date.now() - 1000, rem.id)
  await h.api('POST', '/api/scheduled-messages/flush', admin.token)

  const remInbox = await h.api<InboxItem[]>('GET', '/api/inbox?kind=reminder', admin.token)
  expect(remInbox.some(item => item.message_id === delivered!.id && item.excerpt.includes('Follow up with QA'))).toBe(true)

  // 3. Global DND silences non-urgent Web Push
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  const p256dh = ecdh.getPublicKey().toString('base64url')
  const authSecret = Buffer.alloc(16, 7).toString('base64url')
  await h.api('POST', '/api/push/subscribe', alice.token, {
    endpoint: `${pushServer}/push/alice`,
    keys: { p256dh, auth: authSecret },
  }, 201)

  // Enable DND for Alice for 1 hour
  const updatedAlice = await h.api<User>('PATCH', '/api/users/me', alice.token, {
    dnd_until: Date.now() + 3600_000,
  })
  expect(updatedAlice.dnd_until).toBeGreaterThan(Date.now())

  await h.api('POST', `/api/channels/${general.id}/messages`, admin.token, {
    content: 'Hey @power_alice check this while DND is active',
  }, 201)
  await new Promise(r => setTimeout(r, 80))
  expect(pushHits.length).toBe(0)

  // Disable DND and mention again -> Push fires
  await h.api('PATCH', '/api/users/me', alice.token, { dnd_until: null })
  await h.api('POST', `/api/channels/${general.id}/messages`, admin.token, {
    content: 'Ping @power_alice after DND disabled',
  }, 201)
  await new Promise(r => setTimeout(r, 120))
  expect(pushHits.length).toBeGreaterThanOrEqual(1)

  // 4. Team Audit Logs recorded for role creation & policy creation
  const role = await h.api<Role>('POST', '/api/roles', admin.token, {
    name: 'Reviewer',
    color: '#a855f7',
    permissions: ['view_channel', 'send_messages'],
  }, 201)
  await h.api('POST', '/api/policies', admin.token, {
    pattern: 'rm -rf',
    action: 'deny',
    description: 'Block destructive delete',
  }, 201)
  const audits = await h.api<AuditLog[]>('GET', '/api/admin/audit-logs', admin.token)
  expect(audits.some(a => a.action === 'role.create' && a.target_id === role.id)).toBe(true)
  expect(audits.some(a => a.action === 'policy.create')).toBe(true)
  await h.api('GET', '/api/admin/audit-logs', alice.token, undefined, 403)

  // 5. SQLite FTS5 + combined filters (English, Chinese, from:, has:image, has:link, visibility isolation)
  const imgForm = new FormData()
  imgForm.append('file', new File([Buffer.from('IMG')], 'arch.png', { type: 'image/png' }))
  const imgAtt = await (await fetch(`${h.url}/api/uploads`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.token}` },
    body: imgForm,
  })).json() as Attachment

  await h.api('POST', `/api/channels/${general.id}/messages`, alice.token, {
    content: 'Architecture diagram for 量子网关 https://example.com/arch',
    attachments: [imgAtt],
  }, 201)

  const secret = await h.api<Channel>('POST', '/api/channels', admin.token, {
    type: 'private', name: 'hidden-ops',
  }, 201)
  await h.api('POST', `/api/channels/${secret.id}/messages`, admin.token, {
    content: 'Architecture secret token',
  }, 201)

  // FTS5 English + from: filter + visibility isolation (Alice cannot see hidden-ops)
  const hitEn = await h.api<SearchHit[]>('GET', '/api/search?q=Architecture&from=power_alice&has=image', alice.token)
  expect(hitEn).toHaveLength(1)
  expect(hitEn[0].content).toContain('量子网关')
  expect(hitEn[0].snippet).toBeTruthy()

  // Chinese search + has=link
  const hitZh = await h.api<SearchHit[]>('GET', `/api/search?q=${encodeURIComponent('量子网关')}&has=link`, admin.token)
  expect(hitZh).toHaveLength(1)

  // Ensure hidden-ops is invisible to Alice in search
  const hitSecretAlice = await h.api<SearchHit[]>('GET', '/api/search?q=Architecture', alice.token)
  expect(hitSecretAlice.every(item => item.channel_id !== secret.id)).toBe(true)
})
