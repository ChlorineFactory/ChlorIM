import { and, eq, sql } from 'drizzle-orm'
import type { Attachment } from '@chiorim/shared'
import type { Database } from './db.js'
import { fail } from './errors.js'
import type { PermissionService } from './permissions.js'
import { channels, uploadRecords } from './db.js'

export function registerUpload(db: Database, owner: string, file: Attachment) {
  db.insert(uploadRecords).values({ owner_id: owner, url: file.url, name: file.name, mime: file.mime, size: file.size }).run()
}

// Reading a file shared in a room is not a grant to publish it under another identity.
function owned(db: Database, userId: string, url: string) {
  // The Bun driver returns tuples for raw get(); use a typed projection on both engines.
  return db.select().from(uploadRecords).where(and(eq(uploadRecords.url, url), eq(uploadRecords.owner_id, userId))).get()
}

export function requireAttachments(db: Database, userId: string, files?: Attachment[]) {
  for (const file of files ?? []) {
    const record = owned(db, userId, file.url)
    if (!record || record.name !== file.name || record.size !== file.size || record.mime !== file.mime) {
      fail(400, 'INVALID_ATTACHMENT', '附件不可用，请重新上传。')
    }
  }
}

export function requireUploadedImage(db: Database, userId: string, url?: string | null, mime?: string) {
  if (!url?.startsWith('/uploads/')) return
  const record = owned(db, userId, url)
  if (!record?.mime.startsWith('image/') || (mime && record.mime !== mime)) {
    fail(400, 'INVALID_IMAGE', '请选择自己上传的图片。')
  }
}

export function canReadUpload(db: Database, permissions: PermissionService, userId: string, url: string) {
  if (owned(db, userId, url)) return true
  // Profiles and the shared sticker library are visible to all signed-in users.
  if (db.get(sql`SELECT 1 FROM users WHERE avatar_url = ${url}
    UNION ALL SELECT 1 FROM stickers WHERE url = ${url} LIMIT 1`)) return true
  const rooms = db.select().from(channels).where(sql`${channels.id} IN (
    SELECT m.channel_id FROM message_uploads f JOIN messages m ON m.id = f.message_id WHERE f.url = ${url}
    UNION SELECT channel_id FROM webhooks WHERE avatar_url = ${url}
  )`).all()
  return rooms.some(room => permissions.has(userId, room, 'view_channel'))
}
