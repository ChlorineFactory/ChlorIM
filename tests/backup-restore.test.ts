import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import type { AuthResponse, Message, Provider } from '@chiorim/shared'
import { restoreBackup } from '../apps/server/src/restore.js'
import { createSecretBox } from '../apps/server/src/security.js'
import { openDatabase } from '../apps/server/src/db.js'
import { harness } from './support.js'

async function extract(h: Awaited<ReturnType<typeof harness>>, token: string) {
  const backup = await h.raw('POST', '/api/admin/system/backup', token)
  expect(backup.status).toBe(200)
  expect(backup.headers.get('cache-control')).toBe('no-store')
  const file = join(h.dataDir, 'export.tar.gz')
  const archive = Buffer.from(await backup.arrayBuffer())
  expect(archive.length).toBe(Number(backup.headers.get('content-length')))
  writeFileSync(file, archive)
  const source = join(h.dataDir, 'extracted')
  mkdirSync(source)
  execFileSync('tar', ['-xzf', file, '-C', source])
  expect(readdirSync(source).sort()).toEqual(['chiorim.db', 'manifest.json', 'uploads'])
  return source
}

test('offline recovery checks files and original key, refuses overwrites and does not reactivate old sessions or dispatch jobs', async () => {
  const h = await harness()
  const { token } = await h.person('owner')
  const room = await h.general(token)
  const body = 'a'.repeat(2 * 1024 * 1024)
  const file = await h.upload(token, 'document.txt', body)
  const uploads = join(h.dataDir, 'uploads')
  writeFileSync(join(uploads, 'incomplete.part'), 'not a finished upload')
  const sent = await h.api<Message>('POST', '/api/channels/' + room.id + '/messages', token, {
    content: 'restore this message', attachments: [file],
  }, 201)
  await h.api('POST', '/api/providers', token, { name: 'Private', type: 'openai_compat',
    base_url: 'https://example.invalid', api_key: 'mock-provider-key' }, 201)
  await h.api('POST', '/api/bots', token, { mode: 'bridge', username: 'waiting', display_name: 'Waiting' }, 201)
  await h.api('POST', '/api/channels/' + room.id + '/messages', token, { content: '@waiting task' }, 201)
  await h.api('POST', '/api/scheduled-messages', token, { channel_id: room.id, content: 'scheduled', send_at: Date.now() + 60_000 }, 201)
  const source = await extract(h, token)
  const secretFile = join(h.dataDir, '.secret')
  const target = join(h.dataDir, 'restored')
  expect(readdirSync(join(source, 'uploads'))).toEqual([file.url.split('/').pop()])
  expect(readFileSync(join(source, 'manifest.json'), 'utf8')).not.toContain(readFileSync(secretFile, 'utf8').trim())
  await expect(restoreBackup(source, target, { appSecret: 'wrong' })).rejects.toThrow('密钥')
  expect(existsSync(target)).toBe(false)
  await expect(restoreBackup(source, target, { secretFile })).resolves.toEqual({ schema: 13, uploads: 1 })
  await expect(restoreBackup(source, target, { secretFile })).rejects.toMatchObject({ code: 'EEXIST' })
  const restored = await harness({ dataDir: target })
  await restored.api('GET', '/api/auth/me', token, undefined, 401)
  const login = await restored.api<AuthResponse>('POST', '/api/auth/login', undefined, { username: 'owner', password: 'chior-password' })
  const message = await restored.api<Message>('GET', '/api/messages/' + sent.id, login.token)
  expect(message.content).toBe('restore this message')
  expect(await (await restored.raw('GET', file.url, login.token)).text()).toBe(body)
  expect((await restored.api<Provider[]>('GET', '/api/providers', login.token))[0].has_api_key).toBe(true)
  const encrypted = restored.sqlite.prepare('SELECT api_key_enc FROM providers').get() as { api_key_enc: string }
  expect(createSecretBox(readFileSync(secretFile, 'utf8').trim()).decrypt(encrypted.api_key_enc)).toBe('mock-provider-key')
  expect(restored.sqlite.prepare('SELECT * FROM queued_runs').all()).toEqual([])
  expect(restored.sqlite.prepare('SELECT status FROM scheduled_messages').get()).toEqual({ status: 'cancelled' })
  expect(h.sqlite.prepare('SELECT * FROM queued_runs').all()).toHaveLength(1)
  writeFileSync(join(source, file.url), 'corrupt')
  const failed = target + '-failed'
  await expect(restoreBackup(source, failed, { secretFile })).rejects.toThrow('校验失败')
  expect(existsSync(failed)).toBe(false)
}, 15_000)

test('externally managed APP_SECRET is never saved to the restore target; invalid stored credentials block startup', async () => {
  const appSecret = 'external-test-secret'
  const h = await harness({ appSecret })
  const owner = await h.person('owner')
  await h.upload(owner.token, 'README.md')
  await h.api('POST', '/api/providers', owner.token, { name: 'Model', type: 'openai_compat',
    base_url: 'https://example.invalid', api_key: 'mock-key' }, 201)
  const source = await extract(h, owner.token)
  const target = join(h.dataDir, 'restored')
  await restoreBackup(source, target, { appSecret })
  expect(existsSync(join(target, '.secret'))).toBe(false)
  expect(() => openDatabase(join(target, 'chiorim.db'), createSecretBox('wrong'))).toThrow('APP_SECRET')
  const restored = await harness({ dataDir: target, appSecret })
  expect(restored.sqlite.pragma('integrity_check', { simple: true })).toBe('ok')
}, 10_000)

test('schema 12 upgrade rebuilds existing private attachment access without inventing an uploader', async () => {
  const h = await harness()
  const owner = await h.person('owner')
  const guest = await h.person('guest', await h.invite(owner.token))
  const room = await h.api<{ id: string }>('POST', '/api/channels', owner.token, { name: 'hidden', type: 'private' }, 201)
  const file = await h.upload(owner.token, 'previous.txt', 'version 1.1.0')
  await h.api('POST', '/api/channels/' + room.id + '/messages', owner.token, { content: '', attachments: [file] }, 201)
  await h.api('POST', '/api/providers', owner.token, { name: 'Original', type: 'openai_compat',
    base_url: 'https://example.invalid', api_key: 'stored' }, 201)
  // Remove only migration 13's objects to exercise the real upgrade on populated schema 12.
  h.sqlite.exec(`DROP TRIGGER message_uploads_insert; DROP TRIGGER message_uploads_update;
    DROP TABLE upload_records; DROP TABLE message_uploads;
    ALTER TABLE channel_members DROP COLUMN explicit_member;
    DROP INDEX messages_channel_latest; DROP INDEX stickers_url; DROP INDEX users_avatar; DROP INDEX webhooks_avatar;
    PRAGMA user_version=12;`)
  // Reject wrong credentials before committing DDL or changing user_version.
  expect(() => openDatabase(join(h.dataDir, 'chiorim.db'), createSecretBox('wrong'))).toThrow('APP_SECRET')
  expect(h.sqlite.pragma('user_version', { simple: true })).toBe(12)
  expect(h.sqlite.prepare("SELECT name FROM sqlite_master WHERE name='message_uploads'").get()).toBeUndefined()
  await h.close()
  const upgraded = await harness({ dataDir: h.dataDir })
  expect(upgraded.sqlite.pragma('user_version', { simple: true })).toBe(13)
  expect(upgraded.sqlite.pragma('foreign_key_check')).toEqual([])
  expect(await (await upgraded.raw('GET', file.url, owner.token)).text()).toBe('version 1.1.0')
  await upgraded.api('GET', file.url, guest.token, undefined, 404)
  expect(upgraded.sqlite.prepare('SELECT * FROM upload_records').all()).toEqual([])
}, 10_000)

test('a missing upload prevents an incomplete export; after repair the backup lock is released', async () => {
  const h = await harness()
  const owner = await h.person('owner')
  const file = await h.upload(owner.token, 'a.txt')
  const path = join(h.dataDir, file.url)
  const original = readFileSync(path)
  rmSync(path)
  await expect(h.api('POST', '/api/admin/system/backup', owner.token, undefined, 500))
    .resolves.toMatchObject({ error: { code: 'MISSING_UPLOAD' } })
  writeFileSync(path, original)
  await extract(h, owner.token)
}, 10_000)
