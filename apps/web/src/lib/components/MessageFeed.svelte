<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import { ArrowDown, ArrowUp, Clock3, Forward, MessageSquare, MessageSquareText, Sparkles } from 'lucide-svelte'
  import type { Attachment, Channel } from '@chiorim/shared'
  import { dayKey, formatDay, formatTime } from '$lib/format'
  import type { Workspace } from '$lib/stores/workspace.svelte'
  import MessageRow from './MessageRow.svelte'
  import CouncilGroup from './CouncilGroup.svelte'
  import Markdown from './Markdown.svelte'
  import Avatar from './Avatar.svelte'
  import AttachmentView from './Attachment.svelte'
  import EmptyState from './EmptyState.svelte'
  import FeedSkeleton from './FeedSkeleton.svelte'

  let { workspace, channel, thread = null, preview }: {
    workspace: Workspace; channel: Channel; thread?: string | null; preview: (file: Attachment) => void
  } = $props()

  const feed = $derived(workspace.feed(channel.id, thread))
  const rows = $derived((feed?.rows ?? []).filter(message => !workspace.pendingDeleteIds.has(message.id)))
  const feedBlocks = $derived.by(() => {
    const out: Array<
      | { kind: 'single'; row: typeof rows[number]; prev: typeof rows[number] | undefined }
      | { kind: 'council'; groupId: string; rows: typeof rows; prev: typeof rows[number] | undefined }
    > = []
    let i = 0
    while (i < rows.length) {
      const current = rows[i]
      const prev = rows[i - 1]
      if (current.council_group_id) {
        const gid = current.council_group_id
        const batch = [current]
        while (i + 1 < rows.length && rows[i + 1].council_group_id === gid) {
          i++
          batch.push(rows[i])
        }
        if (batch.length >= 2) {
          out.push({ kind: 'council', groupId: gid, rows: batch, prev })
        } else {
          out.push({ kind: 'single', row: current, prev })
        }
      } else {
        out.push({ kind: 'single', row: current, prev })
      }
      i++
    }
    return out
  })
  const pending = $derived(workspace.pending.filter(row => row.channel === channel.id && (row.payload.thread_root_id ?? null) === thread))
  const root = $derived(thread ? workspace.findMessage(thread) : undefined)
  const title = $derived(channel.type === 'dm' ? channel.dm_peer?.display_name ?? '私聊' : channel.name)
  const unreadMarker = $derived(!thread ? workspace.unreadStartId[channel.id] : null)
  const unreadCountAbove = $derived(!thread && unreadMarker ? rows.filter(r => r.id >= unreadMarker && r.author_id !== workspace.user?.id).length : 0)
  let viewport: HTMLDivElement
  let content: HTMLDivElement
  let atBottom = $state(true)
  let unseenBelow = $state(0)
  let lastSeenCount = $state(0)
  let pendingClock = $state(Date.now())
  let loadingOlder = $state(false)

  $effect(() => {
    const now = Date.now()
    pendingClock = now
    const timers = pending
      .filter(row => row.state !== 'failed' && row.createdAt + 10_000 > now)
      .map(row => setTimeout(() => { pendingClock = Date.now() }, row.createdAt + 10_000 - now))
    return () => { for (const timer of timers) clearTimeout(timer) }
  })

  function jumpUnread() {
    if (!unreadMarker || !viewport) return
    const el = viewport.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(unreadMarker)}"]`)
    if (el) {
      atBottom = false
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }

  function summarizeSelected() {
    const picked = rows.filter(r => workspace.selectedIds.includes(r.id))
    if (!picked.length) return
    const digest = picked.map(r => `[${r.webhook_name ?? r.author.display_name}]: ${r.content.slice(0, 600)}`).join('\n')
    const bot = workspace.roomMembers.find(m => m.kind === 'bot' && !m.disabled)
    const prefix = bot ? `@${bot.username} 请帮我总结以下 ${picked.length} 条聊天记录并提炼待办：\n\n` : `请总结以下 ${picked.length} 条记录：\n\n`
    workspace.saveDraft(channel.id, { text: prefix + digest, attachments: [] })
    workspace.selecting = false
    workspace.selectedIds = []
    workspace.toast('已将选中消息填入输入框，可直接发给 Bot 总结', 'success')
  }

  const markRead = () => {
    if (!thread && workspace.threadId && window.matchMedia('(max-width: 950px)').matches) return
    const last = rows.at(-1)?.id ?? root?.id
    if (last && atBottom) workspace.markRead(channel.id, last)
  }

  function bottom() {
    if (!viewport) return
    viewport.scrollTop = viewport.scrollHeight
    atBottom = true
    unseenBelow = 0
    lastSeenCount = rows.length
    markRead()
  }

  onMount(() => {
    const observer = new ResizeObserver(() => {
      if (atBottom && !loadingOlder && !workspace.highlightedId) bottom()
    })
    observer.observe(content)
    const visible = () => { if (document.visibilityState === 'visible') markRead() }
    document.addEventListener('visibilitychange', visible)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', visible)
    }
  })

  $effect(() => {
    const target = workspace.highlightedId
    if (!target || !viewport) return
    const exists = rows.some(row => row.id === target)
    if (!exists) return
    void tick().then(() => {
      const el = viewport.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(target)}"]`)
      if (el) {
        atBottom = false
        el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
    })
  })

  $effect(() => {
    const count = rows.length + pending.length
    const latest = rows.at(-1)?.id
    const mainVisible = thread || !workspace.threadId || !window.matchMedia('(max-width: 950px)').matches
    if (mainVisible && (count || latest || root?.id)) untrack(() => {
      if (atBottom && !loadingOlder && !workspace.highlightedId) {
        lastSeenCount = rows.length
        unseenBelow = 0
        void tick().then(bottom)
      } else if (!atBottom && rows.length > lastSeenCount) {
        unseenBelow += rows.length - lastSeenCount
        lastSeenCount = rows.length
      }
    })
  })

  async function older() {
    if (!viewport || loadingOlder || feed?.loading || !feed?.before) return
    loadingOlder = true
    const height = viewport.scrollHeight
    const offset = viewport.scrollTop
    try {
      await workspace.loadFeed(channel.id, thread, 'older')
      await tick()
      if (viewport.isConnected) viewport.scrollTop = offset + viewport.scrollHeight - height
    } finally { loadingOlder = false }
  }

  function scroll() {
    atBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 48
    if (atBottom) markRead()
    else if (viewport.scrollTop <= 32 && !feed?.error) void older()
  }

  async function resendPending(nonce: string, ch: string, payload: Workspace['pending'][number]['payload'], state: string) {
    if (state === 'unconfirmed') {
      const ok = await workspace.confirm({
        title: '确认重发',
        description: '服务器可能已收到这条消息，重发可能产生重复。确定仍要重发吗？',
        confirmLabel: '仍要重发',
      })
      if (!ok) return
    }
    workspace.dismissPending(nonce)
    void workspace.submit(ch, payload).catch(error => workspace.report(error))
  }
</script>

<div class="feed-shell" class:bubble-mode={workspace.chatLayout === 'bubble'}>
  {#if unreadCountAbove >= 4 && atBottom}
    <button type="button" class="jump-unread-pill" onclick={jumpUnread}>
      <ArrowUp size={13} /> {unreadCountAbove} 条未读消息
    </button>
  {/if}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (Scroll region is keyboard focusable) -->
  <div class="message-viewport" bind:this={viewport} onscroll={scroll} role="region" aria-label={thread ? 'Thread 回复' : '频道消息'} tabindex="0">
    <div class="message-flow" class:has-top-anchor={Boolean(thread)} bind:this={content}>
      {#if thread && root}
        <div class="thread-origin">
          <div class="kicker"><MessageSquareText size={13} /> 原始消息</div>
          <MessageRow message={root} {workspace} {preview} threadRoot />
        </div>
      {/if}

      {#if feed?.error}
        <div class="feed-status" role="alert">
          {feed.error}
          <button type="button" class="button quiet" onclick={() => workspace.loadFeed(channel.id, thread, 'sync')}>重试</button>
        </div>
      {/if}

      {#if feed?.before}
        <div class="load-earlier">
          {#if loadingOlder}
            <span role="status">正在加载更早的消息…</span>
          {:else}
            <button type="button" class="button quiet" disabled={feed.loading} onclick={older}>
              <ArrowUp size={14} /> 加载更早消息
            </button>
          {/if}
        </div>
      {:else if !feed?.loaded && !feed?.error}
        <FeedSkeleton />
      {:else if feed?.loaded && !thread && (rows.length || channel.topic || channel.system_context)}
        <div class="room-start">
          <h2>{channel.type === 'dm' ? title : `# ${title}`}</h2>
          {#if channel.topic}<p>{channel.topic}</p>{/if}
          {#if channel.system_context}
            <div class="context-pill"><Sparkles size={12} /> 频道共享上下文已启用</div>
          {/if}
        </div>
      {/if}

      {#if feed?.loaded && !feed.error && !rows.length && !pending.length}
        {#if thread}
          <EmptyState icon={MessageSquareText} title="还没有回复" description="在下方输入框回复这条消息" />
        {:else}
          <EmptyState icon={MessageSquare} title="这里还没有消息" description="发第一条消息，或 @ 一个 Bot 开始协作" />
        {/if}
      {/if}

      {#each feedBlocks as item (item.kind === 'council' ? 'council:' + item.groupId : item.row.id)}
        {#if item.kind === 'council'}
          {@const first = item.rows[0]}
          {@const newDay = !item.prev || dayKey(item.prev.created_at) !== dayKey(first.created_at)}
          {#if newDay}
            <div class="date-divider"><time datetime={new Date(first.created_at).toISOString()}>{formatDay(first.created_at)}</time></div>
          {/if}
          <CouncilGroup messages={item.rows} groupId={item.groupId} {workspace} {preview} />
        {:else}
          {@const row = item.row}
          {@const previous = item.prev}
          {@const newDay = !previous || dayKey(previous.created_at) !== dayKey(row.created_at)}
          {@const group = !thread && !newDay && !row.reply_to_id && !row.webhook_name && !previous.webhook_name &&
            previous.author_id === row.author_id && row.created_at - previous.created_at <= 300_000 &&
            previous.status === 'done' && row.status === 'done' && channel.type !== 'board'}
          {#if newDay}
            <div class="date-divider"><time datetime={new Date(row.created_at).toISOString()}>{formatDay(row.created_at)}</time></div>
          {/if}
          {#if unreadMarker && row.id === unreadMarker}
            <div class="unread-divider"><span>新消息</span></div>
          {/if}
          <MessageRow message={row} {group} {workspace} {preview} isBoard={channel.type === 'board'} />
        {/if}
      {/each}

      {#each pending as row (row.nonce)}
        <article class="message-row optimistic">
          <div class="message-gutter">{#if workspace.user}<Avatar user={workspace.user} size={34} />{/if}</div>
          <div class="message-body">
            <header class="message-byline">
              <strong>{workspace.user?.display_name}</strong>
              <time datetime={new Date(row.createdAt).toISOString()}>{formatTime(row.createdAt)}</time>
            </header>
            {#if row.payload.content}<Markdown content={row.payload.content} />{/if}
            {#if row.payload.attachments?.length}
              <div class="attachments">
                {#each row.payload.attachments as file (file.url)}<AttachmentView {file} {preview} />{/each}
              </div>
            {/if}
            {#if row.state === 'failed'}
              <div class="message-status danger" role="status">
                <span>发送失败{row.error ? ` · ${row.error}` : ''}</span>
                <button class="button quiet" type="button" onclick={() => void resendPending(row.nonce, row.channel, row.payload, row.state)}>重试</button>
                <button class="button quiet" type="button" onclick={() => workspace.dismissPending(row.nonce)}>删除</button>
              </div>
            {:else}
              <div class="message-status" role="status">
                <Clock3 size={13} />
                <span>{pendingClock - row.createdAt < 10_000 ? '发送中…' :
                  row.state === 'unconfirmed' ? '网络较慢，发送结果待确认' : '网络较慢，仍在尝试'}</span>
                {#if row.state === 'unconfirmed'}
                  <button class="button quiet" type="button" onclick={() => void resendPending(row.nonce, row.channel, row.payload, row.state)}>重试</button>
                  <button class="button quiet" type="button" onclick={() => workspace.dismissPending(row.nonce)}>删除</button>
                {/if}
              </div>
            {/if}
          </div>
        </article>
      {/each}
    </div>
  </div>
  {#if !atBottom}
    <button type="button" class="jump-bottom button" onclick={bottom}>
      <ArrowDown size={14} /> {unseenBelow > 0 ? `${unseenBelow} 条新消息` : '跳到最新'}
    </button>
  {/if}
  {#if workspace.selecting && !thread}
    <div class="multiselect-bar">
      <span>已选 <strong>{workspace.selectedIds.length}</strong> 条消息</span>
      <div class="row-actions">
        <button type="button" class="button primary compact" disabled={!workspace.selectedIds.length}
          onclick={() => workspace.openForward(workspace.selectedIds)}><Forward size={13} /> 合并 / 逐条转发</button>
        <button type="button" class="button quiet compact" disabled={!workspace.selectedIds.length}
          onclick={summarizeSelected}><Sparkles size={13} /> 发给 Bot 总结</button>
        <button type="button" class="button quiet compact" onclick={() => workspace.toggleSelectMode()}>取消</button>
      </div>
    </div>
  {/if}
</div>
