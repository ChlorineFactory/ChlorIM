import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { expect, test, vi } from 'vitest'
import { maintainDatabase } from '../apps/server/src/db.js'
import { cleanup, client, harness } from './support.js'

test('exposes public healthcheck, serves pre-compressed assets, streams uploads, and prunes expired sessions', async () => {
  const web = mkdtempSync(join(tmpdir(), 'chiorim-web-opt-'))
  cleanup(() => rmSync(web, { recursive: true, force: true }))
  mkdirSync(join(web, '_app', 'immutable'), { recursive: true })
  const jsBody = 'export const payload = "' + 'chiorim-'.repeat(400) + '";'
  writeFileSync(join(web, 'index.html'), '<!doctype html><div id="app">ok</div>')
  writeFileSync(join(web, '_app', 'immutable', 'app.js'), jsBody)
  writeFileSync(join(web, '_app', 'immutable', 'app.js.gz'), gzipSync(jsBody))
  writeFileSync(join(web, '_app', 'immutable', 'app.js.br'), brotliCompressSync(jsBody))

  const h = await harness({ webDistDir: web })

  // 1. Public health endpoint
  const healthRes = await h.raw('GET', '/api/health')
  expect(healthRes.status).toBe(200)
  expect(await healthRes.json()).toMatchObject({ ok: true })

  // 2. Pre-compressed static serving (br preferred over gzip when advertised)
  const brRes = await fetch(h.url + '/_app/immutable/app.js', { headers: { 'Accept-Encoding': 'gzip, br' } })
  expect(brRes.status).toBe(200)
  expect(brRes.headers.get('Vary')).toContain('Accept-Encoding')
  expect(await brRes.text()).toBe(jsBody)

  // 3. Streaming upload download with exact Content-Length
  const owner = await h.person('opt_owner')
  const payload = Buffer.from('a'.repeat(64 * 1024))
  const form = new FormData()
  form.append('file', new Blob([payload], { type: 'text/plain' }), 'large.txt')
  const uploaded = await h.raw('POST', '/api/uploads', owner.token, form)
  expect(uploaded.status).toBe(201)
  const { url } = await uploaded.json() as { url: string }
  const download = await h.raw('GET', url, owner.token)
  expect(download.status).toBe(200)
  expect(download.headers.get('Content-Length')).toBe(String(payload.length))
  expect(Buffer.from(await download.arrayBuffer()).equals(payload)).toBe(true)

  // 4. SQLite memory/storage PRAGMAs & maintenance expired session cleanup
  expect(h.sqlite.pragma('cache_size', { simple: true })).toBe(-8000)
  expect(h.sqlite.pragma('journal_size_limit', { simple: true })).toBe(8388608)
  h.sqlite.prepare("INSERT INTO sessions (id, user_id, expires_at, created_at, last_active_at) VALUES ('expired-sess', ?, ?, ?, ?)")
    .run(owner.user.id, Date.now() - 10_000, Date.now() - 20_000, Date.now() - 20_000)
  maintainDatabase(h.sqlite, false)
  const gone = h.sqlite.prepare("SELECT id FROM sessions WHERE id = 'expired-sess'").get()
  expect(gone).toBeUndefined()
})

test('indexed unread counts on 20k messages, parallel private ranges, and repeated tab fan-out respect revocation', async () => {
  const h = await harness()
  const admin = await h.person('admin')
  const guest = await h.person('reader', await h.invite(admin.token))
  const room = await h.general(admin.token)
  const api = '/api/channels/' + room.id
  const time = Date.now() - 30_000
  const id = (n: number) => String(n).padStart(26, '0')
  const insert = h.sqlite.prepare('INSERT INTO messages(id,channel_id,author_id,content,created_at,updated_at) VALUES (?,?,?,?,?,?)')
  h.sqlite.transaction(() => {
    for (let i = 1; i <= 20_000; i++) {
      insert.run(id(i), room.id, i % 2 ? guest.user.id : admin.user.id, 'fixture ' + i, time + i, time + i)
    }
    h.sqlite.prepare('UPDATE channel_members SET last_read_message_id=? WHERE channel_id=? AND user_id=?')
      .run(id(19_980), room.id, guest.user.id)
  })()
  expect(await h.general(guest.token)).toMatchObject({ unread_count: 10, last_message_at: time + 20_000 })
  const tabs = Array.from({ length: 8 }, () => client(h.wsUrl, guest.token))
  await vi.waitFor(() => expect(tabs.every(tab => tab.events[0]?.type === 'ready')).toBe(true))
  const file = await h.upload(admin.token, 'load.txt', 'abcd'.repeat(64 * 1024))
  await h.api('POST', api + '/messages', admin.token, { content: 'shared', attachments: [file] }, 201)
  const read = (range: string) => h.raw('GET', file.url, guest.token, undefined, { Range: range })
  await Promise.all(Array.from({ length: 32 }, async (_, i) => {
    const res = await read(i % 2 ? 'bytes=-4096' : 'bytes=0-4095')
    expect(res.status).toBe(206)
    expect(await res.text()).toBe('abcd'.repeat(1024))
  }))
  for (const range of ['bytes=-0', 'bytes=999999-', 'bytes=4-2', 'bytes=1-3,5-7']) {
    const response = await read(range)
    expect(response.status).toBe(416)
    expect(response.headers.get('content-range')).toBe('bytes */262144')
    await response.arrayBuffer()
  }
  await h.api('PUT', api + '/permissions/user/' + guest.user.id, admin.token, { allow: [], deny: ['view_channel'] })
  const denied = await read('bytes=-4096')
  expect(denied.status).toBe(404)
  expect(denied.headers.get('content-range')).toBeNull()
  await denied.arrayBuffer()
  await h.api('POST', api + '/messages', admin.token, { content: 'not shared' }, 201)
  for (const tab of tabs) tab.ws.send(JSON.stringify({ type: 'ping' }))
  await vi.waitFor(() => expect(tabs.every(tab => tab.events.some(event => event.type === 'pong'))).toBe(true))
  for (const tab of tabs) {
    expect(tab.events.filter(event => event.type === 'message.created').map(event => event.message.content)).toEqual(['shared'])
    tab.ws.close()
  }
  await vi.waitFor(() => expect(tabs.every(tab => tab.ws.readyState === tab.ws.CLOSED)).toBe(true))
}, 15_000)

test('public mode is explicit and empty uploads do not publish invalid ranges', async () => {
  const h = await harness({ publicUploads: true })
  const owner = await h.person('admin')
  const file = await h.upload(owner.token, 'empty.txt', '')
  const res = await h.raw('GET', file.url)
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toContain('public')
  expect(await res.text()).toBe('')
  const range = await h.raw('GET', file.url, undefined, undefined, { Range: 'bytes=0-' })
  expect(range.status).toBe(416)
  expect(range.headers.get('content-range')).toBe('bytes */0')
  await range.arrayBuffer()
})
