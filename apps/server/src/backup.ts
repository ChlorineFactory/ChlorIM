import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { promisify } from 'node:util'
import type { App, Services } from './app.js'
import { adminOnly } from './auth.js'
import { snapshotUploads } from './db.js'
import { childEnvironment } from '@chiorim/shared/cli'
import { ApiFailure, fail } from './errors.js'

const tar = promisify(execFile)
export const secretMarker = 'chiorim-backup-v1'
const uploadName = /^[a-f0-9]{32}$/

export async function digestFile(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function snapshot(stage: string, { sqlite, dataDir, secret }: Services, signal: AbortSignal) {
  const database = join(stage, 'chiorim.db')
  const schema = sqlite.pragma('user_version', { simple: true }) as number
  // Node copies a bounded number of pages per tick. bun:sqlite uses VACUUM INTO.
  if (typeof sqlite.backup === 'function') {
    await sqlite.backup(database, { progress: () => { signal.throwIfAborted(); return 128 } })
  } else sqlite.prepare('VACUUM INTO ?').run(database)
  signal.throwIfAborted()
  const files: Record<string, string> = { 'chiorim.db': await digestFile(database) }
  const dir = join(dataDir, 'uploads')
  const source = await lstat(dir).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (source) {
    if (!source.isDirectory()) throw new Error('Invalid uploads directory')
    await mkdir(join(stage, 'uploads'), { mode: 0o700 })
    // Completed uploads are immutable. Do not include upload staging files,
    // symlinks, keys or other files that might be present in the data directory.
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      signal.throwIfAborted()
      if (!uploadName.test(entry.name)) continue
      if (!entry.isFile()) throw new Error('Invalid upload')
      const name = 'uploads/' + entry.name
      const dest = join(stage, name)
      await copyFile(join(dir, entry.name), dest, constants.COPYFILE_EXCL)
      files[name] = await digestFile(dest)
    }
  }
  if (snapshotUploads(database).some(name => !files[name])) {
    fail(500, 'MISSING_UPLOAD', '备份缺少数据库引用的文件，请检查上传目录后重试。')
  }
  const manifest = { format: 1, schema, created_at: Date.now(), secret_check: secret.encrypt(secretMarker), files }
  await writeFile(join(stage, 'manifest.json'), JSON.stringify(manifest), { mode: 0o600 })
  const archive = join(stage, 'backup.tar.gz')
  await tar('tar', ['-czf', archive, '-C', stage, 'manifest.json', 'chiorim.db', ...(source ? ['uploads'] : [])],
    { timeout: 10 * 60_000, signal, env: childEnvironment() })
  return { archive, size: (await stat(archive)).size }
}

export function registerBackup(app: App, services: Services) {
  let running = false
  app.post('/api/admin/system/backup', async c => {
    adminOnly(c.get('user'))
    if (running) fail(409, 'BACKUP_BUSY', '已有备份正在进行，请稍后再试。')
    running = true
    let stage: string | undefined
    let streaming = false
    async function cleanup() {
      try { if (stage) await rm(stage, { recursive: true, force: true }) }
      catch { services.opsLog.log('warn', 'system', 'Failed to clean temporary backup directory') }
      finally { running = false }
    }
    try {
      stage = await mkdtemp(join(tmpdir(), 'chiorim-backup-'))
      const { archive, size } = await snapshot(stage, services, c.req.raw.signal).catch(error => {
        if (error instanceof ApiFailure) throw error
        return fail(500, 'BACKUP_FAILED', '备份打包失败，请检查临时磁盘空间和 tar。')
      })
      c.get('recheckAuth')?.()
      adminOnly(c.get('user'))
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
      const note = '导出在线备份 (' + Math.round(size / 1024) + ' KiB)'
      services.opsLog.log('info', 'system', note)
      services.audit.record(c.get('user').id, 'system.backup', 'system', null, note)
      c.header('Content-Type', 'application/gzip')
      c.header('Content-Disposition', 'attachment; filename="chiorim-backup-' + stamp + '.tar.gz"')
      c.header('Cache-Control', 'no-store')
      c.header('Content-Length', String(size))
      const stream = createReadStream(archive, { signal: c.req.raw.signal })
      const body = Readable.toWeb(stream, { strategy: { highWaterMark: 1 } }) as ReadableStream<Uint8Array>
      stream.once('close', () => void cleanup())
      streaming = true
      return c.body(body)
    } finally {
      if (!streaming) await cleanup()
    }
  })
}
