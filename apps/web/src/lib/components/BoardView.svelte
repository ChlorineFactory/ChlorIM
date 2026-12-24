<script lang="ts">
  import { Bot, CheckSquare, Flag, MessageSquare, Plus, SmilePlus, StickyNote, Tag, UserCheck, X } from 'lucide-svelte'
  import EmptyState from './EmptyState.svelte'
  import FeedSkeleton from './FeedSkeleton.svelte'
  import type { Attachment, BoardPriority, BoardStage, Channel, Message } from '@chiorim/shared'
  import { formatStamp } from '$lib/format'
  import type { Workspace } from '$lib/stores/workspace.svelte'
  import Avatar from './Avatar.svelte'
  import AttachmentView from './Attachment.svelte'
  import Markdown from './Markdown.svelte'

  let { workspace, channel, preview }: {
    workspace: Workspace; channel: Channel; preview: (file: Attachment) => void
  } = $props()

  const STAGES: Array<{ id: BoardStage; label: string; color: string }> = [
    { id: 'todo', label: '待办', color: '#8a9894' },
    { id: 'doing', label: '进行中', color: '#38bdf8' },
    { id: 'review', label: '待评审', color: '#f59e0b' },
    { id: 'done', label: '已完成', color: '#34d399' },
  ]
  const PRIORITIES: Array<{ id: BoardPriority; label: string; cls: string }> = [
    { id: 'p0', label: 'P0 紧急', cls: 'prio-p0' },
    { id: 'p1', label: 'P1 高', cls: 'prio-p1' },
    { id: 'p2', label: 'P2 普通', cls: 'prio-p2' },
  ]

  let onlyMine = $state(false)
  let prioFilter = $state<BoardPriority | 'all'>('all')
  let tagQuery = $state('')
  let tagDrafts = $state<Record<string, string>>({})

  const feed = $derived(workspace.messages.feed(channel.id, null))
  const visibleRows = $derived((feed?.rows ?? []).filter(message => !workspace.pendingDeleteIds.has(message.id)))
  const roomBots = $derived(workspace.roomMembers.filter(m => m.kind === 'bot' && !m.disabled))
  const roomHumans = $derived(workspace.roomMembers.filter(m => m.kind === 'human' && !m.disabled))

  function stageOf(msg: Message): BoardStage {
    if (msg.board_stage) return msg.board_stage
    return msg.board_status === 'done' ? 'done' : 'todo'
  }

  const allCards = $derived.by(() => {
    const q = tagQuery.trim().toLowerCase()
    return visibleRows.slice().reverse().filter(item => {
      if (onlyMine && item.assignee_user_id !== workspace.user?.id) return false
      if (prioFilter !== 'all' && item.board_priority !== prioFilter) return false
      if (q) {
        const hitTag = (item.board_tags ?? []).some(t => t.toLowerCase().includes(q))
        const hitText = item.content.toLowerCase().includes(q)
        if (!hitTag && !hitText) return false
      }
      return true
    })
  })

  async function addTag(note: Message) {
    const raw = (tagDrafts[note.id] ?? '').trim().slice(0, 32)
    if (!raw) return
    const next = [...new Set([...(note.board_tags ?? []), raw])].slice(0, 10)
    tagDrafts = { ...tagDrafts, [note.id]: '' }
    await workspace.updateBoardCard(note, { board_tags: next }).catch(e => workspace.report(e))
  }

  async function removeTag(note: Message, tag: string) {
    const next = (note.board_tags ?? []).filter(t => t !== tag)
    await workspace.updateBoardCard(note, { board_tags: next }).catch(e => workspace.report(e))
  }
</script>

<div class="board-shell kanban-shell">
  <div class="board-toolbar">
    <div class="board-tabs">
      <button type="button" class:active={!onlyMine} onclick={() => { onlyMine = false }}>全部任务 ({visibleRows.length})</button>
      <button type="button" class:active={onlyMine} onclick={() => { onlyMine = true }}>
        <CheckSquare size={12} /> 指派给我
      </button>
      <select class="board-filter-select" bind:value={prioFilter} aria-label="按优先级筛选">
        <option value="all">全部优先级</option>
        <option value="p0">仅 P0 紧急</option>
        <option value="p1">仅 P1 高</option>
        <option value="p2">仅 P2 普通</option>
      </select>
      <input class="board-filter-input" type="text" bind:value={tagQuery} placeholder="按标签或关键词筛选…" />
    </div>
    {#if feed?.before}
      <button type="button" class="button quiet compact" disabled={feed.loading}
        onclick={() => workspace.messages.loadFeed(channel.id, null, 'older')}>加载更早卡片</button>
    {/if}
  </div>

  {#if !feed?.loaded && !feed?.error}
    <FeedSkeleton />
  {:else if feed?.error && !visibleRows.length}
    <div class="feed-status" role="alert">
      {feed.error}
      <button type="button" class="button quiet" onclick={() => workspace.messages.loadFeed(channel.id, null, 'sync')}>重试</button>
    </div>
  {:else if !visibleRows.length}
    <EmptyState icon={StickyNote} title="这里还没有消息" description="发第一条消息，或 @ 一个 Bot 开始协作" />
  {:else}
    <div class="kanban-columns">
      {#each STAGES as stage (stage.id)}
        {@const colCards = allCards.filter(item => stageOf(item) === stage.id)}
        <section class="kanban-col">
          <header class="kanban-col-head">
            <span class="kanban-dot" style={`background:${stage.color}`}></span>
            <strong>{stage.label}</strong>
            <span class="kanban-count">{colCards.length}</span>
          </header>

          <div class="kanban-col-body">
            {#each colCards as note (note.id)}
              {@const author = workspace.directory[note.author_id] ?? note.author}
              {@const prioInfo = PRIORITIES.find(p => p.id === note.board_priority)}
              <article class="board-card kanban-card" class:done={stage.id === 'done'}>
                <header class="board-card-head">
                  <div class="member-identity">
                    <Avatar user={author} size={24} />
                    <span>
                      <strong>{note.webhook_name ?? author.display_name}</strong>
                      <small>{formatStamp(note.created_at)}</small>
                    </span>
                  </div>
                  {#if prioInfo}
                    <span class={`prio-badge ${prioInfo.cls}`}><Flag size={10} /> {prioInfo.label}</span>
                  {/if}
                </header>

                <div class="board-card-body">
                  {#if note.content}<Markdown content={note.content} />{/if}
                  {#if note.blocks.some(b => b.type === 'attachment')}
                    <div class="attachments">
                      {#each note.blocks.filter(b => b.type === 'attachment') as file}
                        <AttachmentView {file} {preview} />
                      {/each}
                    </div>
                  {/if}
                </div>

                {#if (note.board_tags ?? []).length}
                  <div class="kanban-tags">
                    {#each note.board_tags ?? [] as t (t)}
                      <span class="kanban-tag">
                        <Tag size={10} /> {t}
                        <button type="button" aria-label="移除标签" onclick={() => void removeTag(note, t)}><X size={10} /></button>
                      </span>
                    {/each}
                  </div>
                {/if}

                <div class="kanban-controls">
                  <select class="kanban-select" value={stageOf(note)} aria-label="切换列状态"
                    onchange={(e) => void workspace.updateBoardCard(note, { board_stage: e.currentTarget.value as BoardStage }).catch(err => workspace.report(err))}>
                    {#each STAGES as s (s.id)}
                      <option value={s.id}>{s.label}</option>
                    {/each}
                  </select>

                  <select class="kanban-select" value={note.board_priority ?? ''} aria-label="设置优先级"
                    onchange={(e) => void workspace.updateBoardCard(note, { board_priority: (e.currentTarget.value || null) as BoardPriority | null }).catch(err => workspace.report(err))}>
                    <option value="">优先级…</option>
                    {#each PRIORITIES as p (p.id)}
                      <option value={p.id}>{p.label}</option>
                    {/each}
                  </select>
                </div>

                <div class="kanban-assignees">
                  <label class="board-assign" title="指派成员">
                    <UserCheck size={12} />
                    <select value={note.assignee_user_id ?? ''}
                      onchange={(e) => void workspace.updateBoardCard(note, { assignee_user_id: e.currentTarget.value || null }).catch(err => workspace.report(err))}>
                      <option value="">指派成员…</option>
                      {#each roomHumans as h (h.id)}
                        <option value={h.id}>{h.display_name}</option>
                      {/each}
                    </select>
                  </label>
                  {#if roomBots.length}
                    <label class="board-assign" title="指派 Bot 在 Thread 中自动执行">
                      <Bot size={12} />
                      <select value={note.assignee_bot_id ?? ''}
                        onchange={(e) => void workspace.updateBoardCard(note, { assignee_bot_id: e.currentTarget.value || null }).catch(err => workspace.report(err))}>
                        <option value="">指派 Bot…</option>
                        {#each roomBots as b (b.id)}
                          <option value={b.id}>@{b.username}</option>
                        {/each}
                      </select>
                    </label>
                  {/if}
                </div>

                <form class="kanban-tag-form" onsubmit={(e) => { e.preventDefault(); void addTag(note) }}>
                  <input
                    type="text"
                    placeholder="+ 标签"
                    maxlength={24}
                    value={tagDrafts[note.id] ?? ''}
                    oninput={(e) => { tagDrafts = { ...tagDrafts, [note.id]: e.currentTarget.value } }}
                  />
                  <button type="submit" class="icon-button" aria-label="添加标签" title="添加标签"><Plus size={12} /></button>
                </form>

                <footer class="board-card-foot">
                  <div class="reaction-row">
                    {#each note.reactions as item (item.emoji)}
                      <button type="button" class="reaction-pill" class:mine={Boolean(workspace.user && item.user_ids.includes(workspace.user.id))}
                        onclick={() => void workspace.react(note.id, item.emoji).catch(e => workspace.report(e))}>
                        <span>{item.emoji}</span><small>{item.count}</small>
                      </button>
                    {/each}
                    <button type="button" class="reaction-pill add-react" title="点赞" aria-label="点赞"
                      onclick={() => void workspace.react(note.id, '👍').catch(e => workspace.report(e))}>
                      <SmilePlus size={12} />
                    </button>
                  </div>
                  <button type="button" class="board-discuss" onclick={() => workspace.openThread(note.id)}>
                    <MessageSquare size={13} />
                    {note.reply_count ? `${note.reply_count}` : '讨论'}
                  </button>
                </footer>
              </article>
            {:else}
              <div class="kanban-col-empty">暂无卡片</div>
            {/each}
          </div>
        </section>
      {/each}
    </div>
  {/if}
</div>
