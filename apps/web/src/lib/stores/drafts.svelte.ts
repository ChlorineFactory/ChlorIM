import { SvelteMap } from 'svelte/reactivity'
import type { Attachment, CodeQuoteBlock } from '@chiorim/shared'

export const scopeKey = (channel: string, thread?: string | null) => thread ? `${channel}/${thread}` : channel

type Draft = { text: string; attachments: Attachment[]; codeQuotes?: CodeQuoteBlock[] }

export class DraftStore {
  // Never persist task instructions or resubmit them when returning to the chat.
  readonly steering = new SvelteMap<string, { run_id: string; text: string; id?: string; busy?: boolean; error?: string }>()
  private items = new SvelteMap<string, Draft>()
  private storageKey = ''
  channelIds = $derived(new Set(
    [...this.items.entries()]
      .filter(([, draft]) => draft.text.trim() || draft.attachments.length || draft.codeQuotes?.length)
      .map(([key]) => key.split('/')[0]),
  ))

  get(key: string) { return this.items.get(key) }

  reset() {
    this.items.clear()
    this.steering.clear()
    this.storageKey = ''
  }

  load(userId: string) {
    this.reset()
    this.storageKey = 'chiorim_drafts:' + userId
    try {
      const raw = localStorage.getItem(this.storageKey)
      const legacy = raw === null ? localStorage.getItem('chiorim_drafts') : null
      const parsed: unknown = JSON.parse(raw ?? legacy ?? '{}')
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      for (const [key, text] of Object.entries(parsed)) {
        if (typeof text === 'string' && text.trim()) this.items.set(key, { text, attachments: [] })
      }
      if (legacy !== null) {
        localStorage.setItem(this.storageKey, legacy)
        localStorage.removeItem('chiorim_drafts')
      }
    } catch { /* Storage may be unavailable. Keep in-memory drafts usable. */ }
  }

  set(key: string, draft: Draft) {
    if (!draft.text && !draft.attachments.length && !draft.codeQuotes?.length) this.items.delete(key)
    else this.items.set(key, draft)
    this.persist()
  }

  delete(key: string) {
    this.items.delete(key)
    this.persist()
  }

  private persist() {
    try {
      const plain: Record<string, string> = {}
      for (const [k, v] of this.items.entries()) {
        if (v.text.trim()) plain[k] = v.text.slice(0, 8000)
      }
      if (this.storageKey) localStorage.setItem(this.storageKey, JSON.stringify(plain))
    } catch { /* ignore */ }
  }

  append(channelId: string, threadId: string | null, snippet: string) {
    const key = scopeKey(channelId, threadId)
    const current = this.items.get(key) ?? { text: '', attachments: [] }
    const sep = current.text && !current.text.endsWith('\n') && !current.text.endsWith(' ') ? '\n' : ''
    this.set(key, { ...current, text: `${current.text}${sep}${snippet}` })
  }
}
