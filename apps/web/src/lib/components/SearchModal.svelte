<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import { ArrowRight, Hash, Paperclip, Search, SearchX, X } from 'lucide-svelte'
  import type { SearchHasFilter, SearchHit } from '@chiorim/shared'
  import { errorText, searchMessages } from '$lib/api'
  import { formatStamp } from '$lib/format'
  import { markdownSummary } from '$lib/markdown'
  import type { Workspace } from '$lib/stores/workspace.svelte'
  import Avatar from './Avatar.svelte'
  import EmptyState from './EmptyState.svelte'
  import RoomIcon from './RoomIcon.svelte'

  let { workspace, close }: { workspace: Workspace; close: () => void } = $props()

  let query = $state(untrack(() => workspace.searchInitialQuery))
  let channelFilter = $state(untrack(() => workspace.searchChannelFilter))
  let fromFilter = $state('')
  let hasFilter = $state<SearchHasFilter | ''>('')
  let dateRange = $state<'' | '24h' | '7d' | '30d'>('')
  let onlyFiles = $state(false)
  let tab = $state<'jump' | 'messages'>(untrack(() => workspace.searchChannelFilter || workspace.searchInitialQuery ? 'messages' : 'jump'))
  let hits = $state<SearchHit[]>([])
  let loading = $state(false)
  let error = $state('')
  let input = $state<HTMLInputElement | undefined>(undefined)
  let dialog = $state<HTMLDialogElement | undefined>(undefined)
  let timer: ReturnType<typeof setTimeout> | undefined
  let controller: AbortController | undefined
  const hasFilters = $derived(Boolean(onlyFiles || channelFilter || fromFilter || hasFilter || dateRange))

  function highlightParts(text: string, q: string): Array<{ text: string; hit: boolean }> {
    const clean = q.trim()
    if (!clean) return [{ text, hit: false }]
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`(${escaped})`, 'gi')
    return text.split(re).filter(Boolean).map(part => ({ text: part, hit: part.toLowerCase() === clean.toLowerCase() }))
  }

  const folderMap = $derived(new Map(workspace.workspaces.map(item => [item.id, item])))
  const dmRooms = $derived(workspace.channels.filter(room => room.type === 'dm'))
  const groupedFilterRooms = $derived.by(() => {
    const known = new Set(workspace.workspaces.map(item => item.id))
    return workspace.workspaces.map((folder, index) => ({
      folder,
      items: workspace.channels.filter(room => room.type !== 'dm' && (room.workspace_id === folder.id || (index === 0 && (!room.workspace_id || !known.has(room.workspace_id))))),
    })).filter(group => group.items.length > 0)
  })

  function folderNameOf(channelId: string) {
    const room = workspace.channels.find(item => item.id === channelId)
    if (!room || room.type === 'dm' || !room.workspace_id) return ''
    return folderMap.get(room.workspace_id)?.name ?? ''
  }

  const quickRooms = $derived(workspace.channels.filter(room => {
    const q = query.trim().toLowerCase()
    const title = room.type === 'dm' ? room.dm_peer?.display_name ?? '' : room.name
    const folderName = room.workspace_id ? (folderMap.get(room.workspace_id)?.name ?? '') : ''
    const dir = room.effective_work_dir ?? ''
    return !q || title.toLowerCase().includes(q) || room.topic.toLowerCase().includes(q)
      || folderName.toLowerCase().includes(q) || dir.toLowerCase().includes(q)
  }).slice(0, 8))

  const quickPeople = $derived(workspace.members.filter(member => {
    if (member.id === workspace.user?.id) return false
    const q = query.trim().replace(/^@/, '').toLowerCase()
    return !q || member.username.includes(q) || member.display_name.toLowerCase().includes(q)
  }).slice(0, 6))

  onMount(() => {
    dialog?.showModal()
    input?.focus()
    if (tab === 'messages') void runSearch()
    return () => {
      clearTimeout(timer)
      controller?.abort()
      dialog?.close()
    }
  })

  async function runSearch() {
    clearTimeout(timer)
    controller?.abort()
    const trimmed = query.trim()
    if (!trimmed && !hasFilters) {
      controller = undefined
      hits = []
      loading = false
      error = ''
      return
    }
    const afterMs = dateRange === '24h' ? Date.now() - 86_400_000
      : dateRange === '7d' ? Date.now() - 7 * 86_400_000
      : dateRange === '30d' ? Date.now() - 30 * 86_400_000
      : undefined
    const request = new AbortController()
    controller = request
    loading = true
    error = ''
    try {
      const result = await searchMessages({
        q: trimmed || undefined,
        channel_id: channelFilter || undefined,
        from: fromFilter || undefined,
        has: hasFilter || undefined,
        after: afterMs,
        has_attachments: onlyFiles ? true : undefined,
        limit: 40,
      }, request.signal)
      if (controller === request) hits = result
    } catch (failure) {
      if (controller === request && !request.signal.aborted) error = errorText(failure)
    } finally {
      if (controller === request) loading = false
    }
  }

  function clearFilters() {
    if (!hasFilters) query = ''
    onlyFiles = false
    channelFilter = ''
    fromFilter = ''
    hasFilter = ''
    dateRange = ''
    void runSearch()
    input?.focus()
  }

  function onInput() {
    if (tab === 'messages' || query.trim().length >= 2) {
      clearTimeout(timer)
      timer = setTimeout(() => void runSearch(), 220)
    }
  }

  async function jump(hit: SearchHit) {
    close()
    await workspace.jumpToMessage(hit.channel_id, hit.id, hit.thread_root_id)
  }

  async function openDm(id: string) {
    close()
    await workspace.dm(id)
  }
</script>

<dialog bind:this={dialog} class="search-dialog" aria-labelledby="search-dialog-title" oncancel={(event) => { event.preventDefault(); close() }}>
  <h2 id="search-dialog-title" class="sr-only">搜索与快速跳转</h2>
  <div class="search-top">
    <Search size={18} />
    <input bind:this={input} bind:value={query} oninput={onInput}
      placeholder={tab === 'jump' ? '输入频道、成员或消息关键词…' : '搜索聊天记录、代码片段或附件…'} />
    <button type="button" class="icon-button" aria-label="关闭搜索" title="关闭搜索" onclick={close}><X size={18} /></button>
  </div>

  <div class="search-bar">
    <div class="search-tabs">
      <button type="button" class:active={tab === 'jump'} onclick={() => { tab = 'jump' }}>快速跳转</button>
      <button type="button" class:active={tab === 'messages'} onclick={() => { tab = 'messages'; void runSearch() }}>搜索消息</button>
    </div>
    {#if tab === 'messages'}
      <div class="search-filters">
        <select bind:value={channelFilter} onchange={() => void runSearch()} aria-label="按频道过滤">
          <option value="">全部频道</option>
          {#each groupedFilterRooms as { folder, items } (folder.id)}
            <optgroup label={folder.name}>
              {#each items as room (room.id)}
                <option value={room.id}># {room.name}{room.work_dir ? ` (${room.work_dir})` : ''}</option>
              {/each}
            </optgroup>
          {/each}
          {#if dmRooms.length}
            <optgroup label="私聊">
              {#each dmRooms as room (room.id)}
                <option value={room.id}>私聊 · {room.dm_peer?.display_name ?? ''}</option>
              {/each}
            </optgroup>
          {/if}
        </select>
        <select bind:value={fromFilter} onchange={() => void runSearch()} aria-label="按发送人过滤">
          <option value="">全部发送人</option>
          {#each workspace.allMembers as m (m.id)}
            <option value={m.username}>{m.display_name} (@{m.username})</option>
          {/each}
        </select>
        <select bind:value={hasFilter} onchange={() => void runSearch()} aria-label="按内容类型过滤">
          <option value="">全部类型</option>
          <option value="image">含图片</option>
          <option value="audio">含语音/音频</option>
          <option value="video">含视频</option>
          <option value="file">含文件</option>
          <option value="link">含链接</option>
        </select>
        <select bind:value={dateRange} onchange={() => void runSearch()} aria-label="按时间过滤">
          <option value="">全部时间</option>
          <option value="24h">近 24 小时</option>
          <option value="7d">近 7 天</option>
          <option value="30d">近 30 天</option>
        </select>
        <label class="chip-toggle">
          <input type="checkbox" bind:checked={onlyFiles} onchange={() => void runSearch()} />
          <Paperclip size={13} /> 仅附件
        </label>
      </div>
    {/if}
  </div>

  <div class="search-results">
    {#if tab === 'jump'}
      {#if quickRooms.length}
        <div class="search-section">
          <h4>频道与私聊</h4>
          {#each quickRooms as room (room.id)}
            {@const folder = room.workspace_id ? folderMap.get(room.workspace_id) : undefined}
            <button type="button" class="search-item" onclick={() => { workspace.select(room.id); close() }}>
              <span class="nav-room-icon"><RoomIcon type={room.type} /></span>
              <span class="search-item-main">
                <strong>
                  {room.type === 'dm' ? room.dm_peer?.display_name ?? '私聊' : room.name}
                  {#if folder && room.type !== 'dm'}<span class="search-folder-tag">{folder.name}{room.work_dir ? ` / ${room.work_dir}` : ''}</span>{/if}
                </strong>
                {#if room.topic}<small>{room.topic}</small>{/if}
              </span>
              <ArrowRight size={14} class="muted" />
            </button>
          {/each}
        </div>
      {/if}
      {#if quickPeople.length}
        <div class="search-section">
          <h4>成员与 Bot（回车或点击发私聊）</h4>
          {#each quickPeople as person (person.id)}
            <button type="button" class="search-item" onclick={() => void openDm(person.id)}>
              <Avatar user={person} size={24} online={person.online} status={person.presence_status} />
              <span class="search-item-main">
                <strong>{person.display_name}{#if person.kind === 'bot'} <span class="bot-tag">BOT</span>{/if}</strong>
                <small>@{person.username}</small>
              </span>
              <ArrowRight size={14} class="muted" />
            </button>
          {/each}
        </div>
      {/if}
      {#if query.trim()}
        <button type="button" class="search-item search-promote" onclick={() => { tab = 'messages'; void runSearch() }}>
          <Search size={15} />
          <span>在全部聊天记录中搜索「{query.trim()}」</span>
          <ArrowRight size={14} />
        </button>
      {/if}
    {:else}
      {#if loading}
        <div class="feed-status"><span class="spinner"></span> 正在搜索…</div>
      {:else if error}
        <p class="form-error">{error}</p>
      {:else if !hits.length}
        {#if query.trim() || hasFilters}
          <EmptyState icon={SearchX} title="没有找到相关消息" description="换个关键词，或去掉筛选条件">
            {#snippet actions()}
              <button type="button" class="button primary compact" onclick={clearFilters}>清除筛选</button>
            {/snippet}
          </EmptyState>
        {:else}
          <p class="feed-status">输入关键词或勾选「仅附件」开始搜索</p>
        {/if}
      {:else}
        {#each hits as hit (hit.id)}
          {@const groupName = folderNameOf(hit.channel_id)}
          {@const excerpt = hit.snippet || markdownSummary(hit.content) || hit.blocks.filter(b => b.type === 'attachment').map(b => `[附件: ${b.name}]`).join(' ')}
          <button type="button" class="search-hit" onclick={() => void jump(hit)}>
            <div class="search-hit-head">
              <Avatar user={hit.author} size={20} />
              <strong>{hit.webhook_name ?? hit.author.display_name}</strong>
              <span class="search-hit-room"><Hash size={11} />{groupName ? `${groupName} / ` : ''}{hit.channel_name || '私聊'}</span>
              <time>{formatStamp(hit.created_at)}</time>
            </div>
            <p>
              {#each highlightParts(excerpt, query) as seg}
                {#if seg.hit}<mark class="search-mark">{seg.text}</mark>{:else}{seg.text}{/if}
              {/each}
            </p>
          </button>
        {/each}
      {/if}
    {/if}
  </div>
</dialog>
