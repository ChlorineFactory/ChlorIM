import { randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { and, desc, eq } from 'drizzle-orm'
import { pollCreateSchema, pollVoteSchema, stickerCreateSchema } from '@chiorim/shared'
import type { LinkPreviewBlock, MessageBlock, PollBlock } from '@chiorim/shared'
import type { App, Services } from './app.js'
import { linkPreviews, messageEdits, messages, polls, pollVotes, stickers, users } from './db.js'
import type { Database, MessageRow, PollRow } from './db.js'
import { body, fail } from './errors.js'
import { requireUploadedImage } from './upload-access.js'

const URL_PATTERN = /https?:\/\/[^\s<>"'`)\]]+/gi
const PREVIEW_TTL_MS = 24 * 60 * 60 * 1000
const MAX_HTML_BYTES = 256 * 1024

export function isPrivateIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase()
  if (clean.startsWith('::ffff:')) return isPrivateIp(clean.slice(7))
  const v = isIP(clean)
  if (v === 4) {
    const parts = clean.split('.').map(Number)
    if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true
    const [a, b] = parts
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    if (a >= 224) return true
    return false
  }
  if (v === 6) {
    if (clean === '::1' || clean === '::') return true
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true
    if (/^fe[89ab]/.test(clean)) return true
    if (clean.startsWith('ff')) return true
    return false
  }
  return true
}

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let url: URL
  try { url = new URL(rawUrl) } catch { throw new Error('Invalid URL') }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Unsupported protocol')
  const host = url.hostname.toLowerCase()
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Blocked local hostname')
  }
  if (isIP(host)) {
    if (isPrivateIp(host)) throw new Error('Blocked private IP')
    return url
  }
  const records = await lookup(host, { all: true, verbatim: true })
  if (!records.length || records.some(r => isPrivateIp(r.address))) {
    throw new Error('Blocked private DNS target')
  }
  return url
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/\s+/g, ' ')
    .trim()
}

export function extractOpenGraph(html: string, url: URL): Omit<LinkPreviewBlock, 'type'> | null {
  const metas = new Map<string, string>()
  const metaRegex = /<meta\s+[^>]*>/gi
  let m: RegExpExecArray | null
  while ((m = metaRegex.exec(html))) {
    const tag = m[0]
    const prop = /(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase()
    const content = /content\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1]
    if (prop && content !== undefined && !metas.has(prop)) {
      metas.set(prop, decodeHtmlEntities(content))
    }
  }
  const rawTitle = metas.get('og:title') ?? metas.get('twitter:title') ?? decodeHtmlEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '')
  const description = (metas.get('og:description') ?? metas.get('twitter:description') ?? metas.get('description') ?? '').slice(0, 400)
  const site_name = (metas.get('og:site_name') ?? url.hostname).slice(0, 120)
  let image_url: string | null = metas.get('og:image') ?? metas.get('twitter:image') ?? null
  if (image_url) {
    try {
      const resolved = new URL(image_url, url)
      image_url = resolved.protocol === 'http:' || resolved.protocol === 'https:' ? resolved.toString().slice(0, 2048) : null
    } catch {
      image_url = null
    }
  }
  const title = rawTitle.slice(0, 240)
  if (!title && !description) return null
  return { url: url.toString().slice(0, 2048), title: title || url.hostname, description, site_name, image_url }
}

export function createRichImService(
  db: Database,
  publishMessageUpdate: (row: MessageRow) => void,
  options?: { allowPrivateFetchInTests?: boolean },
) {
  async function fetchPreview(rawUrl: string): Promise<Omit<LinkPreviewBlock, 'type'> | null> {
    const cleanUrl = rawUrl.replace(/[.,;:!?]+$/, '')
    const cached = db.select().from(linkPreviews).where(eq(linkPreviews.url, cleanUrl)).get()
    if (cached && Date.now() - cached.fetched_at < PREVIEW_TTL_MS) {
      if (!cached.title && !cached.description) return null
      return {
        url: cached.url,
        title: cached.title,
        description: cached.description,
        site_name: cached.site_name,
        image_url: cached.image_url,
      }
    }
    let target = new URL(cleanUrl)
    if (!options?.allowPrivateFetchInTests) {
      target = await assertSafePublicUrl(cleanUrl)
    }
    let current = target
    let response: Response | null = null
    for (let hop = 0; hop < 3; hop++) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 4000)
      try {
        response = await fetch(current.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: { 'User-Agent': 'ChlorIMLinkPreview/1.0', Accept: 'text/html,application/xhtml+xml' },
        })
      } finally {
        clearTimeout(timer)
      }
      if (response.status >= 300 && response.status < 400) {
        const loc = response.headers.get('location')
        if (!loc) return null
        const nextUrl = new URL(loc, current)
        current = options?.allowPrivateFetchInTests ? nextUrl : await assertSafePublicUrl(nextUrl.toString())
        continue
      }
      break
    }
    if (!response || !response.ok) return null
    const ct = response.headers.get('content-type') ?? ''
    if (!ct.toLowerCase().includes('text/html') && !ct.toLowerCase().includes('application/xhtml')) return null

    const reader = response.body?.getReader()
    if (!reader) return null
    const chunks: Uint8Array[] = []
    let total = 0
    while (total < MAX_HTML_BYTES) {
      const { value, done } = await reader.read()
      if (done || !value) break
      const slice = total + value.byteLength > MAX_HTML_BYTES ? value.subarray(0, MAX_HTML_BYTES - total) : value
      chunks.push(slice)
      total += slice.byteLength
    }
    reader.cancel().catch(() => {})
    const html = Buffer.concat(chunks).toString('utf8')
    const meta = extractOpenGraph(html, current)
    db.insert(linkPreviews).values({
      url: cleanUrl,
      title: meta?.title ?? '',
      description: meta?.description ?? '',
      site_name: meta?.site_name ?? '',
      image_url: meta?.image_url ?? null,
      fetched_at: Date.now(),
    }).onConflictDoUpdate({
      target: linkPreviews.url,
      set: {
        title: meta?.title ?? '',
        description: meta?.description ?? '',
        site_name: meta?.site_name ?? '',
        image_url: meta?.image_url ?? null,
        fetched_at: Date.now(),
      },
    }).run()
    return meta ? { ...meta, url: cleanUrl } : null
  }

  function unfurlMessageLinks(row: MessageRow) {
    if (!row.content || row.status !== 'done') return
    const urls = [...new Set([...row.content.matchAll(URL_PATTERN)].map(m => m[0].replace(/[.,;:!?]+$/, '')))].slice(0, 2)
    if (!urls.length) return
    void (async () => {
      const previews: LinkPreviewBlock[] = []
      for (const u of urls) {
        try {
          const meta = await fetchPreview(u)
          if (meta) previews.push({ type: 'link_preview', ...meta })
        } catch {
          // Ignore SSRF blocks, DNS failures, timeouts, or non-HTML endpoints.
        }
      }
      if (!previews.length) return
      const current = db.select().from(messages).where(eq(messages.id, row.id)).get()
      if (!current) return
      const existingUrls = new Set(
        current.blocks_json.filter((b): b is LinkPreviewBlock => b.type === 'link_preview').map(b => b.url),
      )
      const fresh = previews.filter(p => !existingUrls.has(p.url))
      if (!fresh.length) return
      const updated = db.update(messages)
        .set({ blocks_json: [...current.blocks_json, ...fresh], updated_at: Date.now() })
        .where(eq(messages.id, current.id))
        .returning().get()
      if (updated) publishMessageUpdate(updated)
    })()
  }

  function buildPollBlock(poll: PollRow): PollBlock {
    const votes = db.select().from(pollVotes).where(eq(pollVotes.poll_id, poll.id)).all()
    const options = poll.options_json.map((text, index) => {
      const voters = votes.filter(v => v.option_index === index).map(v => v.user_id)
      return {
        text,
        votes: voters.length,
        user_ids: poll.anonymous ? [] : voters,
      }
    })
    return {
      type: 'poll',
      poll_id: poll.id,
      question: poll.question,
      options,
      multi_select: poll.multi_select,
      anonymous: poll.anonymous,
      closed_at: poll.closed_at,
      total_votes: votes.length,
    }
  }

  function syncPollMessage(poll: PollRow): MessageRow | undefined {
    const msg = db.select().from(messages).where(eq(messages.id, poll.message_id)).get()
    if (!msg) return
    const nextBlock = buildPollBlock(poll)
    const blocks: MessageBlock[] = msg.blocks_json.some(b => b.type === 'poll' && b.poll_id === poll.id)
      ? msg.blocks_json.map(b => (b.type === 'poll' && b.poll_id === poll.id ? nextBlock : b))
      : [...msg.blocks_json, nextBlock]
    const updated = db.update(messages).set({ blocks_json: blocks, updated_at: Date.now() })
      .where(eq(messages.id, msg.id)).returning().get()
    if (updated) publishMessageUpdate(updated)
    return updated
  }

  return { fetchPreview, unfurlMessageLinks, buildPollBlock, syncPollMessage }
}

export type RichImService = ReturnType<typeof createRichImService>

export function registerRichIm(app: App, { db, chat, permissions, richIm }: Services) {
  // 1. SSRF-safe explicit link preview check (also used by composer / tests)
  app.get('/api/link-preview', async c => {
    const raw = c.req.query('url')?.trim()
    if (!raw) fail(400, 'INVALID_URL', 'URL query parameter is required')
    try {
      await assertSafePublicUrl(raw)
    } catch (error) {
      fail(400, 'BLOCKED_URL', error instanceof Error ? error.message : 'URL is not allowed')
    }
    const preview = await richIm.fetchPreview(raw).catch(() => null)
    return c.json({ preview })
  })

  // 2. Real-time Polls
  app.post('/api/channels/:id/polls', async c => {
    const input = await body(c, pollCreateSchema)
    const user = c.get('user')
    const room = chat.access(c.req.param('id'), user.id)
    if (room.archived_at) fail(403, 'CHANNEL_ARCHIVED', 'Channel is archived and read-only')
    if (!permissions.has(user.id, room, 'send_messages')) fail(403, 'FORBIDDEN', 'Requires send_messages permission')
    if (input.thread_root_id) chat.root(room.id, input.thread_root_id)

    const pollId = randomUUID()
    const now = Date.now()
    const initialBlock: PollBlock = {
      type: 'poll',
      poll_id: pollId,
      question: input.question,
      options: input.options.map(text => ({ text, votes: 0, user_ids: [] })),
      multi_select: input.multi_select,
      anonymous: input.anonymous,
      closed_at: null,
      total_votes: 0,
    }
    const row = db.transaction(() => {
      const msg = chat.insert({
        channel_id: room.id,
        thread_root_id: input.thread_root_id ?? null,
        author_id: user.id,
        content: `📊 **投票**：${input.question}`,
        blocks_json: [initialBlock],
      })
      db.insert(polls).values({
        id: pollId,
        message_id: msg.id,
        channel_id: room.id,
        question: input.question,
        options_json: input.options,
        multi_select: input.multi_select,
        anonymous: input.anonymous,
        closed_at: null,
        created_by: user.id,
        created_at: now,
      }).run()
      return msg
    })
    return c.json(chat.created(row), 201)
  })

  app.post('/api/polls/:id/vote', async c => {
    const { option_index } = await body(c, pollVoteSchema)
    const user = c.get('user')
    const poll = db.select().from(polls).where(eq(polls.id, c.req.param('id'))).get()
    if (!poll) fail(404, 'POLL_NOT_FOUND', 'Poll not found')
    const room = chat.access(poll.channel_id, user.id)
    if (room.archived_at) fail(403, 'CHANNEL_ARCHIVED', 'Channel is archived')
    if (!permissions.has(user.id, room, 'add_reactions')) fail(403, 'FORBIDDEN', 'Requires add_reactions permission to vote')
    if (poll.closed_at) fail(400, 'POLL_CLOSED', 'This poll is already closed')
    if (option_index >= poll.options_json.length) fail(400, 'INVALID_OPTION', 'Poll option index out of range')

    db.transaction(() => {
      const existing = db.select().from(pollVotes)
        .where(and(eq(pollVotes.poll_id, poll.id), eq(pollVotes.option_index, option_index), eq(pollVotes.user_id, user.id)))
        .get()
      if (existing) {
        db.delete(pollVotes)
          .where(and(eq(pollVotes.poll_id, poll.id), eq(pollVotes.option_index, option_index), eq(pollVotes.user_id, user.id)))
          .run()
      } else {
        if (!poll.multi_select) {
          db.delete(pollVotes).where(and(eq(pollVotes.poll_id, poll.id), eq(pollVotes.user_id, user.id))).run()
        }
        db.insert(pollVotes).values({
          poll_id: poll.id,
          option_index,
          user_id: user.id,
          created_at: Date.now(),
        }).run()
      }
    })
    const updated = richIm.syncPollMessage(poll)
    return c.json(updated ? chat.dto(updated) : { ok: true })
  })

  app.post('/api/polls/:id/close', c => {
    const user = c.get('user')
    const poll = db.select().from(polls).where(eq(polls.id, c.req.param('id'))).get()
    if (!poll) fail(404, 'POLL_NOT_FOUND', 'Poll not found')
    const room = chat.access(poll.channel_id, user.id)
    if (!user.is_admin && poll.created_by !== user.id && !permissions.has(user.id, room, 'manage_messages')) {
      fail(403, 'FORBIDDEN', 'Only poll creator or message manager can close poll')
    }
    const closed = db.update(polls).set({ closed_at: Date.now() }).where(eq(polls.id, poll.id)).returning().get()!
    const updated = richIm.syncPollMessage(closed)
    return c.json(updated ? chat.dto(updated) : { ok: true })
  })

  // 3. Custom Stickers
  app.get('/api/stickers', c => {
    return c.json(db.select().from(stickers).orderBy(stickers.pack, desc(stickers.created_at)).all())
  })

  app.post('/api/stickers', async c => {
    const input = await body(c, stickerCreateSchema)
    requireUploadedImage(db, c.get('user').id, input.url, input.mime)
    const row = db.insert(stickers).values({
      id: randomUUID(),
      name: input.name,
      pack: input.pack,
      url: input.url,
      mime: input.mime,
      created_by: c.get('user').id,
      created_at: Date.now(),
    }).returning().get()
    return c.json(row, 201)
  })

  app.delete('/api/stickers/:id', c => {
    const user = c.get('user')
    const row = db.select().from(stickers).where(eq(stickers.id, c.req.param('id'))).get()
    if (!row) fail(404, 'STICKER_NOT_FOUND', 'Sticker not found')
    if (!user.is_admin && row.created_by !== user.id) fail(403, 'FORBIDDEN', 'Only sticker creator or admin can delete')
    db.delete(stickers).where(eq(stickers.id, row.id)).run()
    return c.json({ ok: true } as const)
  })

  // 4. Message Edit History
  app.get('/api/messages/:id/edits', c => {
    const msg = chat.messageRow(c.req.param('id'))
    chat.access(msg.channel_id, c.get('user').id)
    const rows = db.select({
      id: messageEdits.id,
      message_id: messageEdits.message_id,
      editor_id: messageEdits.editor_id,
      editor_name: users.display_name,
      previous_content: messageEdits.previous_content,
      edited_at: messageEdits.edited_at,
    }).from(messageEdits)
      .innerJoin(users, eq(users.id, messageEdits.editor_id))
      .where(eq(messageEdits.message_id, msg.id))
      .orderBy(desc(messageEdits.edited_at))
      .all()
    return c.json(rows)
  })
}
