<script lang="ts">
  import { AtSign, CheckCheck, CornerUpLeft, Inbox, MessageSquare, ShieldAlert } from 'lucide-svelte'
  import type { InboxItem } from '@chiorim/shared'
  import { formatStamp } from '$lib/format'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace }: { workspace: Workspace } = $props()
  let filter = $state<'all' | 'mention' | 'reply' | 'approval'>('all')

  const items = $derived(workspace.inbox.filter(item => {
    if (filter === 'all') return true
    if (filter === 'reply') return item.kind === 'reply' || item.kind === 'thread'
    return item.kind === filter
  }))

  async function jump(item: InboxItem) {
    if (!item.read_at) void workspace.markInboxItemRead(item.id)
    await workspace.jumpToMessage(item.channel_id, item.message_id)
  }
</script>

<div class="drawer-section inbox-drawer">
  <div class="inbox-tabs">
    <button type="button" class:active={filter === 'all'} onclick={() => { filter = 'all' }}>全部</button>
    <button type="button" class:active={filter === 'mention'} onclick={() => { filter = 'mention' }}>@提及</button>
    <button type="button" class:active={filter === 'reply'} onclick={() => { filter = 'reply' }}>回复</button>
    <button type="button" class:active={filter === 'approval'} onclick={() => { filter = 'approval' }}>待审批</button>
    {#if workspace.unreadInboxCount > 0}
      <button type="button" class="icon-button" style="margin-left: auto;" title="全部标为已读"
        onclick={() => void workspace.markAllInboxItemsRead()}>
        <CheckCheck size={14} />
      </button>
    {/if}
  </div>

  {#if workspace.inboxLoading && !items.length}
    <div class="feed-status"><span class="spinner"></span> 载入收件箱…</div>
  {:else}
    <div class="inbox-list">
      {#each items as item (item.id)}
        <button type="button" class="inbox-card" class:unread={!item.read_at} onclick={() => void jump(item)}>
          <div class="inbox-card-head">
            <span class="inbox-kind">
              {#if item.kind === 'mention'}<AtSign size={12} /> 提及
              {:else if item.kind === 'approval'}<ShieldAlert size={12} /> 审批
              {:else if item.kind === 'thread'}<MessageSquare size={12} /> Thread
              {:else}<CornerUpLeft size={12} /> 回复{/if}
            </span>
            <strong>{item.actor_name}</strong>
            <small>#{item.channel_name}</small>
            <time>{formatStamp(item.created_at)}</time>
          </div>
          <p class="inbox-excerpt">{item.excerpt}</p>
        </button>
      {:else}
        <div class="feed-status">
          <Inbox size={16} />
          <span>{filter === 'all' ? '收件箱清爽无积压' : '该分类暂无消息'}</span>
        </div>
      {/each}
    </div>
  {/if}
</div>
