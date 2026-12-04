<script lang="ts">
  import { Plus, Search, Trash2, Upload, X } from 'lucide-svelte'
  import type { Sticker } from '@chiorim/shared'
  import { createSticker, deleteSticker, errorText, listStickers, upload } from '$lib/api'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let {
    workspace,
    mode = 'insert',
    onSelectEmoji,
    onSelectSticker,
    onClose,
  }: {
    workspace: Workspace
    mode?: 'insert' | 'reaction'
    onSelectEmoji: (emoji: string) => void
    onSelectSticker?: (sticker: Sticker) => void
    onClose: () => void
  } = $props()

  $effect(() => workspace.registerFloatingLayer(onClose))

  const GROUPS: Array<{ id: string; label: string; items: Array<{ e: string; k: string }> }> = [
    {
      id: 'recent',
      label: '常用',
      items: [
        { e: '👍', k: 'ok good thumbs up' }, { e: '❤️', k: 'love heart' }, { e: '😂', k: 'laugh lol' },
        { e: '🎉', k: 'party celebrate' }, { e: '🔥', k: 'fire hot' }, { e: '👀', k: 'eyes look' },
        { e: '🚀', k: 'rocket ship deploy' }, { e: '✅', k: 'done check ok' }, { e: '❌', k: 'no fail cross' },
        { e: '🙏', k: 'thanks pray' }, { e: '🤔', k: 'think' }, { e: '💡', k: 'idea bulb' },
      ],
    },
    {
      id: 'faces',
      label: '表情',
      items: [
        { e: '😀', k: 'smile grin' }, { e: '😄', k: 'happy' }, { e: '😅', k: 'sweat' }, { e: '🤣', k: 'rofl' },
        { e: '😊', k: 'blush' }, { e: '😉', k: 'wink' }, { e: '😍', k: 'heart eyes' }, { e: '🥳', k: 'party' },
        { e: '😎', k: 'cool' }, { e: '🤯', k: 'mind blown' }, { e: '😭', k: 'cry' }, { e: '😤', k: 'angry' },
        { e: '😱', k: 'shock' }, { e: '😴', k: 'sleep' }, { e: '🫡', k: 'salute' }, { e: '🤝', k: 'handshake' },
      ],
    },
    {
      id: 'gestures',
      label: '手势',
      items: [
        { e: '👏', k: 'clap' }, { e: '🙌', k: 'hooray' }, { e: '💪', k: 'strong' }, { e: '👌', k: 'ok' },
        { e: '✌️', k: 'peace' }, { e: '🤞', k: 'fingers crossed' }, { e: '👋', k: 'wave hi' }, { e: '🫶', k: 'heart hands' },
        { e: '👎', k: 'thumbs down' }, { e: '☝️', k: 'point' }, { e: '🧠', k: 'brain' }, { e: '⚡', k: 'fast zap' },
      ],
    },
    {
      id: 'dev',
      label: '研发',
      items: [
        { e: '🐛', k: 'bug' }, { e: '🔧', k: 'fix wrench' }, { e: '🛠️', k: 'tools' }, { e: '🧪', k: 'test' },
        { e: '📦', k: 'package release' }, { e: '🔒', k: 'lock security' }, { e: '🔑', k: 'key' }, { e: '📝', k: 'memo doc' },
        { e: '📌', k: 'pin' }, { e: '⚠️', k: 'warn alert' }, { e: '🚨', k: 'sos alarm' }, { e: '🤖', k: 'bot ai' },
        { e: '💻', k: 'code laptop' }, { e: '📊', k: 'chart poll' }, { e: '⏰', k: 'clock alarm' }, { e: '🎯', k: 'target' },
      ],
    },
  ]

  let tab = $state<string>('recent')
  let query = $state('')
  let stickers = $state<Sticker[]>([])
  let loadedStickers = $state(false)
  let uploading = $state(false)
  let uploadError = $state('')
  let fileInput = $state<HTMLInputElement | undefined>(undefined)

  async function ensureStickers() {
    if (loadedStickers) return
    try {
      stickers = await listStickers()
      loadedStickers = true
    } catch { /* ignore */ }
  }

  $effect(() => {
    if (tab === 'stickers') void ensureStickers()
  })

  const filteredEmojis = $derived.by(() => {
    const q = query.trim().toLowerCase()
    if (!q) return GROUPS.find(g => g.id === tab)?.items ?? []
    return GROUPS.flatMap(g => g.items).filter(i => i.e.includes(q) || i.k.includes(q))
  })

  async function handleStickerUpload(event: Event) {
    const input = event.currentTarget as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    uploading = true
    uploadError = ''
    try {
      const uploaded = await upload(file)
      const name = file.name.replace(/\.[^.]+$/, '').slice(0, 40) || '自定义贴纸'
      const created = await createSticker({ name, pack: '自定义表情包', url: uploaded.url, mime: uploaded.mime })
      stickers = [created, ...stickers]
    } catch (e) {
      uploadError = errorText(e)
    } finally {
      uploading = false
    }
  }

  async function removeSticker(id: string) {
    try {
      await deleteSticker(id)
      stickers = stickers.filter(s => s.id !== id)
    } catch (e) {
      uploadError = errorText(e)
    }
  }
</script>

<div class="emoji-picker-popover" role="dialog" aria-label="表情与贴纸">
  <div class="emoji-picker-head">
    <div class="emoji-search">
      <Search size={13} />
      <input type="text" bind:value={query} placeholder="搜索表情…" />
    </div>
    <button type="button" class="icon-btn" onclick={onClose} aria-label="关闭" title="关闭"><X size={14} /></button>
  </div>

  <div class="emoji-tabs">
    {#each GROUPS as g}
      <button type="button" class:active={tab === g.id} onclick={() => { tab = g.id; query = '' }}>{g.label}</button>
    {/each}
    {#if mode === 'insert' && onSelectSticker}
      <button type="button" class:active={tab === 'stickers'} onclick={() => { tab = 'stickers'; query = '' }}>贴纸</button>
    {/if}
  </div>

  {#if tab === 'stickers' && mode === 'insert' && onSelectSticker}
    <div class="sticker-pane">
      <div class="sticker-toolbar">
        <span class="hint-text">点击直接发送贴纸</span>
        <button type="button" class="btn-secondary btn-xs" disabled={uploading} onclick={() => fileInput?.click()}>
          <Upload size={12} /> {uploading ? '上传中…' : '上传贴纸'}
        </button>
        <input bind:this={fileInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden onchange={handleStickerUpload} />
      </div>
      {#if uploadError}<p class="error-inline">{uploadError}</p>{/if}
      {#if !stickers.length}
        <div class="empty-mini">暂无自定义贴纸，点击右上角上传 PNG/GIF/WebP</div>
      {:else}
        <div class="sticker-grid">
          {#each stickers as s (s.id)}
            <div class="sticker-cell">
              <button type="button" class="sticker-btn" title={s.name} aria-label={s.name} onclick={() => { onSelectSticker?.(s); onClose() }}>
                <img src={s.url} alt={s.name} loading="lazy" />
              </button>
              {#if workspace.user?.is_admin || workspace.user?.id === s.created_by}
                <button type="button" class="sticker-del" title="删除贴纸" aria-label={`删除贴纸 ${s.name}`} onclick={() => removeSticker(s.id)}><Trash2 size={11} /></button>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {:else}
    <div class="emoji-grid">
      {#each filteredEmojis as item}
        <button type="button" class="emoji-cell" aria-label={item.e} title={item.e}
          onclick={() => { onSelectEmoji(item.e); if (mode === 'reaction') onClose() }}>
          {item.e}
        </button>
      {/each}
    </div>
  {/if}
</div>
