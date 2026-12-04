<script lang="ts">
  import { onMount } from 'svelte'
  import { BellRing, Bookmark, CheckSquare, Copy, CornerUpLeft, Forward, GitFork, MessageSquare, Pencil, Pin, Trash2 } from 'lucide-svelte'
  import type { Message } from '@chiorim/shared'

  let { x, y, message, canEdit, canPin, bookmarked, pinned, close, onAction }: {
    x: number
    y: number
    message: Message
    canEdit: boolean
    canPin: boolean
    bookmarked: boolean
    pinned: boolean
    close: () => void
    onAction: (kind: 'reply' | 'thread' | 'forward' | 'select' | 'copy' | 'bookmark' | 'pin' | 'fork' | 'edit' | 'delete' | 'remind_20m' | 'remind_1h' | 'remind_9am') => void
  } = $props()

  let remindOpen = $state(false)
  let menu = $state<HTMLDivElement | undefined>(undefined)

  onMount(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    menu?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
    return () => {
      if (!previous?.isConnected) return
      const active = document.activeElement
      if (!active || active === document.body || menu?.contains(active)) previous.focus()
    }
  })

  function onMenuKeydown(event: KeyboardEvent) {
    const items = Array.from(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])
    if (!items.length) return
    const index = items.indexOf(document.activeElement as HTMLElement)
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    const move = event.key === 'ArrowDown' ? (index + 1) % items.length
      : event.key === 'ArrowUp' ? (index - 1 + items.length) % items.length
      : event.key === 'Home' ? 0
      : event.key === 'End' ? items.length - 1
      : -1
    if (move < 0) return
    event.preventDefault()
    items[move]?.focus()
  }
  const clampedX = $derived(typeof window !== 'undefined' ? Math.min(x, window.innerWidth - 210) : x)
  const clampedY = $derived(typeof window !== 'undefined' ? Math.min(y, window.innerHeight - 360) : y)

  function pick(kind: Parameters<typeof onAction>[0]) {
    close()
    onAction(kind)
  }
</script>

<svelte:window onclick={close} onkeydown={(e) => { if (e.key === 'Escape') close() }} />

<div bind:this={menu} class="ctx-menu" style={`left:${Math.max(8, clampedX)}px;top:${Math.max(8, clampedY)}px`} role="menu"
  onclick={(e) => e.stopPropagation()} onkeydown={onMenuKeydown} tabindex="-1">
  <button type="button" role="menuitem" onclick={() => pick('reply')}><CornerUpLeft size={14} /> 引用回复</button>
  {#if !message.thread_root_id}
    <button type="button" role="menuitem" onclick={() => pick('thread')}><MessageSquare size={14} /> 在 Thread 中回复</button>
  {/if}
  <button type="button" role="menuitem" onclick={() => pick('forward')}><Forward size={14} /> 转发消息</button>
  <button type="button" role="menuitem" onclick={() => pick('select')}><CheckSquare size={14} /> 多选消息</button>
  <button type="button" role="menuitem" onclick={() => pick('copy')}><Copy size={14} /> 复制全文</button>
  <button type="button" role="menuitem" onclick={() => pick('bookmark')}><Bookmark size={14} /> {bookmarked ? '取消收藏' : '收藏消息'}</button>
  <button type="button" role="menuitem" onclick={() => { remindOpen = !remindOpen }}><BellRing size={14} /> 稍后提醒我 ▸</button>
  {#if remindOpen}
    <div class="ctx-submenu">
      <button type="button" role="menuitem" onclick={() => pick('remind_20m')}>20 分钟后</button>
      <button type="button" role="menuitem" onclick={() => pick('remind_1h')}>1 小时后</button>
      <button type="button" role="menuitem" onclick={() => pick('remind_9am')}>明早 09:00</button>
    </div>
  {/if}
  <button type="button" role="menuitem" onclick={() => pick('fork')}><GitFork size={14} /> 从此分叉</button>
  {#if canPin}
    <button type="button" role="menuitem" onclick={() => pick('pin')}><Pin size={14} /> {pinned ? '取消置顶' : '置顶消息'}</button>
  {/if}
  {#if canEdit}
    <hr />
    <button type="button" role="menuitem" onclick={() => pick('edit')}><Pencil size={14} /> 编辑消息</button>
    <button type="button" role="menuitem" class="danger-item" onclick={() => pick('delete')}><Trash2 size={14} /> 撤回 / 删除</button>
  {/if}
</div>
