<script lang="ts">
  import { Bookmark, CheckSquare, Copy, CornerUpLeft, Forward, GitFork, MessageSquare, Pencil, Pin, Trash2 } from 'lucide-svelte'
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
    onAction: (kind: 'reply' | 'thread' | 'forward' | 'select' | 'copy' | 'bookmark' | 'pin' | 'fork' | 'edit' | 'delete') => void
  } = $props()

  const clampedX = $derived(typeof window !== 'undefined' ? Math.min(x, window.innerWidth - 196) : x)
  const clampedY = $derived(typeof window !== 'undefined' ? Math.min(y, window.innerHeight - 310) : y)

  function pick(kind: Parameters<typeof onAction>[0]) {
    close()
    onAction(kind)
  }
</script>

<svelte:window onclick={close} onkeydown={(e) => { if (e.key === 'Escape') close() }} />

<div class="ctx-menu" style={`left:${Math.max(8, clampedX)}px;top:${Math.max(8, clampedY)}px`} role="menu"
  onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()} tabindex="-1">
  <button type="button" role="menuitem" onclick={() => pick('reply')}><CornerUpLeft size={14} /> 引用回复</button>
  {#if !message.thread_root_id}
    <button type="button" role="menuitem" onclick={() => pick('thread')}><MessageSquare size={14} /> 在 Thread 中回复</button>
  {/if}
  <button type="button" role="menuitem" onclick={() => pick('forward')}><Forward size={14} /> 转发消息</button>
  <button type="button" role="menuitem" onclick={() => pick('select')}><CheckSquare size={14} /> 多选消息</button>
  <button type="button" role="menuitem" onclick={() => pick('copy')}><Copy size={14} /> 复制全文</button>
  <button type="button" role="menuitem" onclick={() => pick('bookmark')}><Bookmark size={14} /> {bookmarked ? '取消收藏' : '收藏消息'}</button>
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
