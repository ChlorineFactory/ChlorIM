import { constants } from 'node:fs'
import { link, mkdir, open, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { attachmentSchema } from '@chiorim/shared'
import type { Attachment } from '@chiorim/shared'
import { fail } from './errors.js'
import { randomHex } from './security.js'
import type { App, Services } from './app.js'
import { canReadUpload, registerUpload } from './upload-access.js'

const imageMime = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp', 'image/x-icon', 'image/vnd.microsoft.icon'])
const audioMime = new Set(['audio/webm', 'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/aac', 'audio/x-m4a', 'audio/flac'])
const videoMime = new Set(['video/mp4', 'video/webm', 'video/quicktime', 'video/ogg'])
const textMime = new Set(['text/plain', 'text/markdown', 'text/csv', 'text/tab-separated-values', 'text/x-python',
  'text/x-shellscript', 'text/x-c', 'text/x-java-source', 'text/x-go', 'text/x-rust', 'text/yaml', 'application/yaml',
  'application/json', 'application/xml', 'text/xml', 'text/javascript', 'application/javascript', 'text/css', 'text/html',
  'application/typescript', 'application/x-sh', 'application/toml', 'application/sql'])
const docMime = new Set(['application/pdf', 'application/zip', 'application/x-zip-compressed', 'application/gzip'])
const sourceExtension = /\.(?:txt|md|csv|tsv|log|json|jsonl|yaml|yml|toml|xml|js|mjs|cjs|ts|tsx|jsx|py|sh|zsh|rb|go|rs|c|cpp|h|java|kt|swift|sql|css|html|vue|svelte)$/i
const MAX_HEADER_BYTES = 8192

export function uploadMime(type: string, name: string) {
  const base = type.split(';')[0]?.trim().toLowerCase() ?? ''
  if ((!base || base === 'application/octet-stream') && sourceExtension.test(name)) return 'text/plain'
  if (!base) {
    const ext = name.toLowerCase().split('.').pop() ?? ''
    const extMap: Record<string, string> = {
      mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac',
      mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
    }
    if (extMap[ext]) return extMap[ext]
  }
  return base || type
}

async function inspectUpload(dataDir: string, id: string, maxBytes = 100 * 1024 * 1024) {
  if (!/^[a-f0-9]{32}$/.test(id)) return
  const path = join(dataDir, 'uploads', id)
  try {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    let valid = false
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.size > maxBytes + MAX_HEADER_BYTES) return
      const probe = Buffer.allocUnsafe(Math.min(info.size, MAX_HEADER_BYTES + 1))
      const { bytesRead } = await handle.read(probe, 0, probe.length, 0)
      const end = probe.subarray(0, bytesRead).indexOf(10)
      if (end < 0 || end > MAX_HEADER_BYTES) return
      const dataStart = end + 1
      const dataLength = info.size - dataStart
      if (dataLength < 0 || dataLength > maxBytes) return
      let meta: unknown
      try { meta = JSON.parse(probe.subarray(0, end).toString('utf8')) } catch { return }
      const parsed = attachmentSchema.safeParse(meta)
      if (!parsed.success || parsed.data.url !== `/uploads/${id}` || parsed.data.size !== dataLength) return
      valid = true
      return { handle, metadata: parsed.data, start: dataStart }
    } finally { if (!valid) await handle.close() }
  } catch (error) {
    if (['ENOENT', 'ELOOP', 'EISDIR', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return
    throw error
  }
}

export async function readUpload(dataDir: string, id: string, maxBytes = 100 * 1024 * 1024) {
  const header = await inspectUpload(dataDir, id, maxBytes)
  if (!header) return
  const { handle } = header
  try {
    const data = Buffer.allocUnsafe(header.metadata.size)
    let offset = 0
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, header.start + offset)
      if (bytesRead === 0) return
      offset += bytesRead
    }
    return { metadata: header.metadata, data }
  } finally { await handle.close() }
}

export function registerUploads(app: App, { dataDir, db, permissions }: Services, uploadLimit: number, publicUploads: boolean) {
  const directory = join(dataDir, 'uploads')
  app.post('/api/uploads', async c => {
    let fields: FormData
    try { fields = await c.req.formData() }
    catch { return fail(400, 'INVALID_UPLOAD', 'Expected multipart/form-data') }
    c.get('recheckAuth')?.()
    const file = fields.get('file')
    if (!file || typeof file === 'string') fail(400, 'INVALID_UPLOAD', 'Upload a multipart file field named file')
    if (file.size > uploadLimit) fail(413, 'FILE_TOO_LARGE', 'File exceeds the upload limit')
    const name = file.name.replace(/[\\/\x00-\x1f\x7f]/g, '_').slice(0, 255) || 'attachment'
    const mime = uploadMime(file.type, name)
    if (!imageMime.has(mime) && !audioMime.has(mime) && !videoMime.has(mime) && !textMime.has(mime) && !docMime.has(mime)) {
      fail(415, 'UNSUPPORTED_MEDIA_TYPE', 'Unsupported file type')
    }
    const rawDuration = fields.get('duration_ms')
    const durationMs = typeof rawDuration === 'string' && /^\d+$/.test(rawDuration) ? Number(rawDuration) : undefined
    const id = randomHex(16)
    const attachment: Attachment = {
      url: `/uploads/${id}`,
      name,
      mime,
      size: file.size,
      ...(durationMs !== undefined ? { duration_ms: Math.min(durationMs, 3600_000) } : {}),
    }
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const path = join(directory, id)
    const temporary = path + '.part'
    const handle = await open(temporary, 'wx', 0o600)
    try {
      await handle.writeFile(JSON.stringify(attachment) + '\n')
      await handle.writeFile(file.stream())
      await handle.sync()
      await handle.close()
      await link(temporary, path)
      try {
        c.get('recheckAuth')?.()
        registerUpload(db, c.get('user').id, attachment)
      } catch (error) {
        await rm(path, { force: true })
        throw error
      }
    } finally {
      await handle.close()
      await rm(temporary, { force: true })
    }
    return c.json(attachment, 201)
  })
  app.get('/uploads/:filename', async c => {
    const upload = await inspectUpload(dataDir, c.req.param('filename'))
    if (!upload) fail(404, 'FILE_NOT_FOUND', 'File not found')
    let streaming = false
    try {
      if (!publicUploads) c.get('recheckAuth')?.()
      if (!publicUploads && !canReadUpload(db, permissions, c.get('user').id, upload.metadata.url)) {
        fail(404, 'FILE_NOT_FOUND', 'File not found')
      }
      const total = upload.metadata.size
      const isInline = imageMime.has(upload.metadata.mime) || audioMime.has(upload.metadata.mime) || videoMime.has(upload.metadata.mime)
      c.header('Content-Type', upload.metadata.mime)
      c.header('Accept-Ranges', 'bytes')
      c.header('X-Content-Type-Options', 'nosniff')
      c.header('Content-Security-Policy', "sandbox; default-src 'none'")
      c.header('Cache-Control', publicUploads ? 'public, max-age=31536000, immutable' : 'private, no-store')
      if (!isInline) c.header('Content-Disposition', 'attachment')

      const range = c.req.header('Range')
      let start = 0
      let end = total - 1
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim())
        if (match) {
          start = match[1] ? Number(match[1]) : Math.max(0, total - Number(match[2]))
          if (match[1] && match[2]) end = Math.min(end, Number(match[2]))
        }
        if (!match || start > end || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
          c.header('Content-Range', `bytes */${total}`)
          return c.body(null, 416)
        }
        c.header('Content-Range', `bytes ${start}-${end}/${total}`)
      }
      c.header('Content-Length', String(end - start + 1))
      const status = range ? 206 : 200
      if (!total || c.req.method === 'HEAD') return c.body(null, status)
      const stream = upload.handle.createReadStream({ signal: c.req.raw.signal, start: upload.start + start, end: upload.start + end })
      const response = c.body(Readable.toWeb(stream, { strategy: { highWaterMark: 1 } }) as ReadableStream<Uint8Array>, status)
      streaming = true
      return response
    } finally {
      if (!streaming) await upload.handle.close()
    }
  })
}
