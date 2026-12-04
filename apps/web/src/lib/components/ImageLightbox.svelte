<script lang="ts">
  import { ChevronLeft, ChevronRight, Download, X, ZoomIn, ZoomOut } from 'lucide-svelte'
  import type { Attachment } from '@chiorim/shared'
  import { formatSize } from '$lib/format'

  let {
    images,
    index = 0,
    onClose,
  }: {
    images: Attachment[]
    index?: number
    onClose: () => void
  } = $props()

  let current = $state(0)
  let zoomed = $state(false)

  $effect(() => {
    current = Math.min(Math.max(0, index), Math.max(0, images.length - 1))
    zoomed = false
  })

  const file = $derived(images[current] ?? images[0])

  function prev() {
    if (images.length <= 1) return
    current = (current - 1 + images.length) % images.length
    zoomed = false
  }
  function next() {
    if (images.length <= 1) return
    current = (current + 1) % images.length
    zoomed = false
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') onClose()
    else if (e.key === 'ArrowLeft') prev()
    else if (e.key === 'ArrowRight') next()
  }
</script>

<svelte:window onkeydown={onKey} />

{#if file}
  <div class="lightbox-backdrop" role="dialog" aria-modal="true" aria-label="图片预览" tabindex="-1"
    onclick={e => { if (e.target === e.currentTarget) onClose() }}
    onkeydown={e => { if (e.key === 'Escape') onClose() }}>
    <div class="lightbox-topbar">
      <div class="lightbox-title">
        <strong>{file.name}</strong>
        <span>{formatSize(file.size)}{images.length > 1 ? ` · ${current + 1} / ${images.length}` : ''}</span>
      </div>
      <div class="lightbox-actions">
        <button type="button" class="icon-btn" title={zoomed ? '还原' : '放大'} aria-label={zoomed ? '还原' : '放大'} onclick={() => zoomed = !zoomed}>
          {#if zoomed}<ZoomOut size={16} />{:else}<ZoomIn size={16} />{/if}
        </button>
        <a href={file.url} download={file.name} class="icon-btn" title="下载原图" aria-label="下载原图"><Download size={16} /></a>
        <button type="button" class="icon-btn" title="关闭" aria-label="关闭" onclick={onClose}><X size={18} /></button>
      </div>
    </div>

    <div class="lightbox-stage">
      {#if images.length > 1}
        <button type="button" class="lightbox-nav prev" onclick={prev} aria-label="上一张" title="上一张"><ChevronLeft size={24} /></button>
      {/if}
      <button type="button" class="avatar-trigger" onclick={() => zoomed = !zoomed}
        aria-label={zoomed ? '缩小图片' : '放大图片'} title={zoomed ? '缩小图片' : '放大图片'}>
        <img src={file.url} alt={file.name} class:zoomed />
      </button>
      {#if images.length > 1}
        <button type="button" class="lightbox-nav next" onclick={next} aria-label="下一张" title="下一张"><ChevronRight size={24} /></button>
      {/if}
    </div>
  </div>
{/if}
