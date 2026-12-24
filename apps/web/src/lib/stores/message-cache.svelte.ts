import { messageSchema, type ClientDown, type Message } from '@chiorim/shared'
import { api, ApiFailure, errorText, messages } from '$lib/api'
import { scopeKey } from './drafts.svelte'

type Feed = {
  rows: Message[]
  before: string | null
  loading: boolean
  loaded: boolean
  error: string
}

const compareIds = (a: Message, b: Message) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0
const sorted = (rows: Iterable<Message>) => Array.from(rows).sort(compareIds)
const newFeed = (): Feed => ({ rows: [], before: null, loading: false, loaded: false, error: '' })

type Context = {
  signal: () => AbortSignal
  retainedDetails: () => (string | null | undefined)[]
  missing: (id: string) => void
  report: (error: unknown) => void
}

/** Channel/thread pages, single-message lookups and live updates share one cache. */
export class MessageCache {
  private feeds = $state<Record<string, Feed>>({})
  private details = $state<Record<string, Message | null>>({})
  private feedOrder: string[] = []
  // Events received during pagination must win over older HTTP snapshots.
  private syncMarks = new Map<string, Map<string, Message | null>>()
  private syncAgain = new Set<string>()
  private detailLoading = new Map<string, { changed: boolean }>()

  constructor(private context: Context) {}

  reset() {
    this.feeds = {}
    this.details = {}
    this.feedOrder = []
    this.syncMarks.clear()
    this.syncAgain.clear()
    this.detailLoading.clear()
  }

  dropChannel(channel: string) {
    for (const key of Object.keys(this.feeds)) {
      if (key.split('/')[0] !== channel) continue
      delete this.feeds[key]
      this.syncAgain.delete(key)
    }
    for (const [id, message] of Object.entries(this.details)) {
      if (message?.channel_id === channel) delete this.details[id]
    }
  }

  private changed(id: string) {
    const request = this.detailLoading.get(id)
    if (request) request.changed = true
  }

  reactions(id: string, reactions: Message['reactions']) {
    for (const [key, feed] of Object.entries(this.feeds)) {
      const target = feed.rows.find(row => row.id === id)
      if (!target) continue
      target.reactions = reactions
      this.syncMarks.get(key)?.set(id, target)
    }
    const detail = this.details[id]
    if (detail) detail.reactions = reactions
    this.changed(id)
  }

  delta(event: Extract<ClientDown, { type: 'message.delta' }>) {
    const key = scopeKey(event.channel_id, event.thread_root_id)
    const marks = this.syncMarks.get(key)
    const row = this.feeds[key]?.rows.find(item => item.id === event.message_id) ?? this.details[event.message_id] ?? marks?.get(event.message_id)
    if (!row || row.status !== 'streaming') return
    marks?.set(row.id, row)
    this.changed(row.id)
    if (event.part === 'text') row.content += event.delta ?? ''
    if (event.part === 'thinking') {
      const last = row.blocks.at(-1)
      if (last?.type === 'thinking') last.text += event.delta ?? ''
      else row.blocks.push({ type: 'thinking', text: event.delta ?? '' })
    }
    if (event.tool) {
      const index = row.blocks.findIndex(block => block.type === 'tool_call' && block.id === event.tool?.id)
      if (index === -1) row.blocks.push({ ...event.tool, type: 'tool_call' })
      else row.blocks[index] = { ...row.blocks[index], ...event.tool, type: 'tool_call' }
    }
    if (event.prompt) {
      const index = row.blocks.findIndex(block => block.type === 'prompt' && block.id === event.prompt?.id)
      if (index === -1) row.blocks.push({ ...event.prompt, type: 'prompt' })
      else row.blocks[index] = { ...row.blocks[index], ...event.prompt, type: 'prompt' }
    }
    if (Object.hasOwn(this.details, row.id)) this.details[row.id] = row
  }

  prune(protectedKeys: Set<string>) {
    // Trim inactive feeds to latest 80 messages to keep DOM & heap bounded.
    for (const [key, feed] of Object.entries(this.feeds)) {
      if (protectedKeys.has(key) || feed.loading) continue
      if (feed.rows.some(row => row.status === 'streaming' || row.status === 'queued')) { protectedKeys.add(key); continue }
      if (feed.rows.length > 80) {
        feed.rows = feed.rows.slice(-80)
        feed.before = feed.rows[0]?.id ?? feed.before
      }
    }

    // Evict least-recently-used inactive feeds beyond 8 cached views.
    const keep: string[] = []
    for (const key of this.feedOrder) {
      if (!this.feeds[key]) continue
      if (protectedKeys.has(key) || this.feeds[key].loading || keep.length < 8) {
        keep.push(key)
      } else {
        delete this.feeds[key]
      }
    }
    this.feedOrder = keep

    // Cap single-message detail cache at 120 entries.
    const detailKeys = Object.keys(this.details)
    if (detailKeys.length > 120) {
      const keepDetails = new Set(this.context.retainedDetails().filter((id): id is string => Boolean(id)))
      let toDrop = detailKeys.length - 120
      for (const id of detailKeys) {
        if (toDrop <= 0) break
        if (keepDetails.has(id)) continue
        delete this.details[id]
        toDrop--
      }
    }
  }

  async loadAround(channel: string, thread: string | null, targetId: string) {
    const key = scopeKey(channel, thread)
    const feed = this.ensureFeed(channel, thread)
    if (feed.rows.some(row => row.id === targetId)) return
    const signal = this.context.signal()
    feed.loading = true
    feed.error = ''
    try {
      const page = await messages(channel, { thread, around: targetId, limit: 50 }, signal)
      if (signal.aborted || this.feeds[key] !== feed) return
      const merged = new Map(feed.rows.map(row => [row.id, row]))
      for (const row of page.messages) merged.set(row.id, row)
      feed.rows = sorted(merged.values())
      feed.before = page.next_before
      feed.loaded = true
    } catch (error) {
      if (!signal.aborted) this.context.report(error)
    } finally {
      feed.loading = false
    }
  }

  feed(channel: string, thread?: string | null) {
    return this.feeds[scopeKey(channel, thread)]
  }

  private ensureFeed(channel: string, thread?: string | null) {
    const key = scopeKey(channel, thread)
    this.feeds[key] ??= newFeed()
    this.feedOrder = [key, ...this.feedOrder.filter(item => item !== key)]
    return this.feeds[key]
  }

  async loadFeed(channel: string, thread: string | null, direction: 'older' | 'sync') {
    const key = scopeKey(channel, thread)
    const feed = this.ensureFeed(channel, thread)
    if (feed.loading) {
      if (direction === 'sync') this.syncAgain.add(key)
      return
    }
    if (direction === 'older' && !feed.before) return
    const signal = this.context.signal()
    feed.loading = true
    feed.error = ''
    const marks = new Map<string, Message | null>()
    this.syncMarks.set(key, marks)
    try {
      const oldest = direction === 'sync' ? feed.rows[0]?.id : undefined
      const baseline = new Set(feed.rows.map(row => row.id))
      const pulled = new Map<string, Message>()
      let before = direction === 'older' ? feed.before : null
      do {
        const page = await messages(channel, { thread, before }, signal)
        if (signal.aborted || this.feeds[key] !== feed) return
        for (const row of page.messages) pulled.set(row.id, row)
        before = page.next_before
        if (!oldest || page.messages.some(row => row.id <= oldest)) break
      } while (before)
      const current = new Map(feed.rows.map(row => [row.id, row]))
      if (direction === 'sync') {
        for (const id of baseline) if (!marks.has(id) && !pulled.has(id)) current.delete(id)
      }
      for (const [id, row] of pulled) {
        const live = marks.get(id)
        if (live === null) continue
        const latest = live ?? row
        current.set(id, latest)
        if (Object.hasOwn(this.details, id)) this.details[id] = latest
      }
      feed.rows = sorted(current.values())
      feed.before = before
      feed.loaded = true
    } catch (error) {
      if (signal.aborted || this.feeds[key] !== feed) return
      feed.error = errorText(error)
      if (error instanceof ApiFailure && error.status === 401) this.context.report(error)
    } finally {
      if (this.syncMarks.get(key) === marks) this.syncMarks.delete(key)
      feed.loading = false
      if (!signal.aborted && this.feeds[key] === feed && this.syncAgain.delete(key)) void this.loadFeed(channel, thread, 'sync')
    }
  }

  findMessage(id: string) {
    for (const feed of Object.values(this.feeds)) {
      const row = feed.rows.find(row => row.id === id)
      if (row) return row
    }
    return this.details[id] ?? undefined
  }

  // The server publishes the action before replying over HTTP. A delayed
  // snapshot must not replace the new run's already-streamed text or tools.
  async runAction(id: string, request: () => Promise<Message>) {
    const before = this.findMessage(id)
    const signal = this.context.signal()
    const result = await request()
    if (!signal.aborted && this.findMessage(id) === before) this.applyMessage(result)
  }

  async loadDetail(id: string, refresh = false) {
    if (this.detailLoading.has(id) || (!refresh && this.findMessage(id))) return
    const signal = this.context.signal()
    const request = { changed: false }
    this.detailLoading.set(id, request)
    try {
      const row = await api(`/messages/${id}`, messageSchema, 'GET', undefined, signal)
      if (signal.aborted || request.changed) return
      this.details[id] = row
      this.applyMessage(row)
    } catch (error) {
      if (signal.aborted || request.changed) return
      if (error instanceof ApiFailure && error.status === 404) {
        this.details[id] = null
        this.context.missing(id)
      } else this.context.report(error)
    } finally {
      if (!signal.aborted) this.detailLoading.delete(id)
    }
  }

  applyMessage(message: Message, insert = false) {
    const key = scopeKey(message.channel_id, message.thread_root_id)
    const feed = this.feeds[key]
    const index = feed?.rows.findIndex(row => row.id === message.id) ?? -1
    const current = index >= 0 ? feed.rows[index] : undefined
    if (current && current.updated_at > message.updated_at) return
    this.syncMarks.get(key)?.set(message.id, message)
    this.changed(message.id)
    if (feed && (insert || current)) {
      if (current) feed.rows[index] = message
      else if (!feed.rows.length || feed.rows.at(-1)!.id < message.id) feed.rows.push(message)
      else feed.rows = sorted([...feed.rows, message])
    }
    if (Object.hasOwn(this.details, message.id) || this.context.retainedDetails().includes(message.id)) this.details[message.id] = message
  }

  remove(channelId: string, messageId: string) {
    for (const [key, feed] of Object.entries(this.feeds)) {
      if (key.split('/')[0] !== channelId) continue
      this.syncMarks.get(key)?.set(messageId, null)
      if (feed.rows.some(row => row.id === messageId)) feed.rows = feed.rows.filter(row => row.id !== messageId)
    }
    this.changed(messageId)
    delete this.details[messageId]
  }
}
