import { constants } from 'node:fs'
import { chmod, copyFile, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { digestFile, secretMarker } from './backup.js'
import { openDatabase, referencedUploads } from './db.js'
import { createSecretBox } from './security.js'

const manifestSchema = z.object({
  format: z.literal(1), schema: z.number().int().positive(), created_at: z.number().int().positive(),
  secret_check: z.string().min(1),
  files: z.record(z.string().regex(/^(?:chiorim\.db|uploads\/[0-9a-f]{32})$/), z.string().regex(/^[0-9a-f]{64}$/)),
})

type Keys = { appSecret?: string; secretFile?: string }

/** Offline only. Never modify the source, overwrite an existing directory or
 * launch network services while inspecting a restored database. */
export async function restoreBackup(source: string, target: string, keys: Keys) {
  if (Boolean(keys.appSecret) === Boolean(keys.secretFile)) throw new Error('请只提供 APP_SECRET 或 --secret-file 其中一项。')
  const value = keys.secretFile ? (await readFile(keys.secretFile, 'utf8')).trim() : keys.appSecret!
  if (keys.secretFile && !/^[a-f0-9]{64}$/.test(value)) throw new Error('无效的 .secret 文件。')
  const secret = createSecretBox(value)
  const manifest = manifestSchema.parse(JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8')))
  if (!manifest.files['chiorim.db']) throw new Error('备份清单缺少数据库。')
  try {
    if (secret.decrypt(manifest.secret_check) !== secretMarker) throw new Error()
  } catch { throw new Error('密钥不匹配或备份清单损坏。') }
  const entries = Object.entries(manifest.files)
  if (entries.length > 1 && !(await lstat(join(source, 'uploads'))).isDirectory()) throw new Error('附件目录无效。')
  // mkdir is an exclusive claim. Never perform cleanup if the claim fails.
  await mkdir(target, { mode: 0o700 })
  try {
    await mkdir(join(target, 'uploads'), { mode: 0o700 })
    for (const [name, hash] of entries) {
      const from = join(source, name)
      const dest = join(target, name)
      if (!(await lstat(from)).isFile()) throw new Error('备份包含非普通文件。')
      await copyFile(from, dest, constants.COPYFILE_EXCL)
      await chmod(dest, 0o600)
      if (await digestFile(dest) !== hash) throw new Error('备份文件校验失败：' + name)
    }
    const { sqlite } = openDatabase(join(target, 'chiorim.db'), secret, manifest.schema)
    try {
      if (sqlite.pragma('integrity_check', { simple: true }) !== 'ok' || (sqlite.pragma('foreign_key_check') as unknown[]).length) {
        throw new Error('SQLite 完整性校验失败。')
      }
      if (referencedUploads(sqlite).some(name => !manifest.files[name])) {
        throw new Error('数据库引用了备份清单中缺失的附件。')
      }
      // A restored copy may be older than the most recent successful delivery.
      // Keep historical messages, but never replay jobs or revive stale sessions.
      sqlite.transaction(() => sqlite.exec(`
        DELETE FROM sessions;
        DELETE FROM push_subscriptions;
        UPDATE automations SET enabled=0;
        UPDATE im_bridges SET enabled=0;
        UPDATE messages SET status='aborted', error_message='从备份恢复，原排队任务已取消。'
          WHERE id IN (SELECT message_id FROM queued_runs);
        DELETE FROM queued_runs;
        UPDATE scheduled_messages SET status='cancelled' WHERE status='pending';
        UPDATE message_reminders SET fired_at=0 WHERE fired_at IS NULL;
      `))()
      sqlite.pragma('wal_checkpoint(TRUNCATE)')
      if (keys.secretFile) await writeFile(join(target, '.secret'), value + '\n', { mode: 0o600, flag: 'wx' })
      return { schema: sqlite.pragma('user_version', { simple: true }), uploads: entries.length - 1 }
    } finally { sqlite.close() }
  } catch (error) {
    await rm(target, { recursive: true, force: true })
    throw error
  }
}

export async function runRestore(args: string[]) {
  const [source, target, flag, secretFile, extra] = args
  if (!source || !target || extra !== undefined || (flag !== undefined && (flag !== '--secret-file' || !secretFile))) {
    console.error('用法：chiorim-server restore <可信备份解压目录> <不存在的目标目录> [--secret-file <原 .secret 路径>]')
    process.exitCode = 1
  } else {
    try {
      const result = await restoreBackup(source, target, { appSecret: process.env.APP_SECRET, secretFile })
      console.log('恢复完成：数据库版本 ' + result.schema + '，附件 ' + result.uploads + ' 个。请重新登录并检查已停用的自动化和 IM 桥接。')
    } catch (error) {
      console.error(error instanceof Error ? error.message : '恢复失败')
      process.exitCode = 1
    }
  }
}
