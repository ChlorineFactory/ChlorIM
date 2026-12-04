<script lang="ts">
  import {
    Archive, ArrowDownUp, BellOff, Bookmark, CheckCheck, ChevronDown, ChevronRight, Copy, Filter, Folder, FolderOpen,
    FolderPlus, Inbox, PencilLine, Plus, Search, Settings, Settings2, Star, UsersRound, X,
  } from 'lucide-svelte'
  import { profilePatchSchema, userSchema } from '@chiorim/shared'
  import type { Channel, PresenceStatus, Workspace as FolderGroup } from '@chiorim/shared'
  import { api, copyText } from '$lib/api'
  import { shortPath } from '$lib/format'
  import { PRESENCE_META } from '$lib/presets'
  import { shortcuts } from '$lib/shortcuts'
  import type { Workspace } from '$lib/stores/workspace.svelte'
  import RoomIcon from './RoomIcon.svelte'
  import Avatar from './Avatar.svelte'

  let { workspace, open, blocked = false, close, openNewFolder, openEditFolder, openNewChannel, openDmPicker, openGroupDmPicker }: {
    workspace: Workspace
    open: boolean
    blocked?: boolean
    close: () => void
    openNewFolder: () => void
    openEditFolder: (folder: FolderGroup) => void
    openNewChannel: (folderId?: string) => void
    openDmPicker: () => void
    openGroupDmPicker: () => void
  } = $props()

  let collapsed = $state(loadCollapsed())

  function loadCollapsed(): Record<string, boolean> {
    try {
      const value: unknown = JSON.parse(localStorage.getItem('chior-collapsed-folders') ?? '{}')
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        return Object.fromEntries(Object.entries(value).filter(([, collapsed]) => collapsed === true))
      }
    } catch { /* optional */ }
    return {}
  }
  let dmOpen = $state(true)
  let archivedOpen = $state(false)
  let onlyUnread = $state(false)
  let sortMode = $state<'default' | 'recent'>('default')
  let statusMenu = $state(false)
  let statusDraft = $state('')
  let savingStatus = $state(false)

  function matchesFilter(room: Channel) {
    if (!onlyUnread) return true
    return room.id === workspace.activeId || room.unread_count > 0 || (room.mention_count ?? 0) > 0
  }

  function sortRooms(list: Channel[]) {
    if (sortMode === 'recent') {
      return [...list].sort((a, b) => (b.last_message_at ?? b.created_at) - (a.last_message_at ?? a.created_at))
    }
    return list
  }

  const knownFolderIds = $derived(new Set(workspace.workspaces.map(item => item.id)))
  const starredRooms = $derived(sortRooms(workspace.channels.filter(room => room.starred && !room.archived_at && matchesFilter(room))))
  const archivedRooms = $derived(workspace.channels.filter(room => Boolean(room.archived_at) && room.type !== 'dm'))
  const dms = $derived(workspace.channels.filter(room => room.type === 'dm' && matchesFilter(room))
    .sort((a, b) => (b.last_message_at ?? b.created_at) - (a.last_message_at ?? a.created_at)))
  const dmPeerIds = $derived(new Set(workspace.channels.filter(r => r.type === 'dm').map(room => room.dm_peer?.id).filter((id): id is string => Boolean(id))))
  const quickBots = $derived(workspace.members.filter(member => member.kind === 'bot' && !dmPeerIds.has(member.id)))
  const hasBoundFolder = $derived(workspace.workspaces.some(group => Boolean(group.work_dir)))
  const dmUnreadTotal = $derived(dms.reduce((sum, room) => sum + (room.muted ? 0 : room.unread_count), 0))

  function hasDraft(channelId: string) {
    return channelId !== workspace.activeId && workspace.draftChannelIds.has(channelId)
  }

  function roomsFor(folder: FolderGroup, index: number) {
    return sortRooms(workspace.channels.filter(room => {
      if (room.type === 'dm' || room.archived_at) return false
      if (!matchesFilter(room)) return false
      if (room.workspace_id === folder.id) return true
      return index === 0 && (!room.workspace_id || !knownFolderIds.has(room.workspace_id))
    }))
  }

  function canManageFolder(folder: FolderGroup) {
    return Boolean(workspace.user?.is_admin || workspace.user?.id === folder.created_by)
  }

  function hostState(folder: FolderGroup) {
    if (!folder.host_bot_id && !folder.host_name) return null
    const bot = folder.host_bot_id ? workspace.allMembers.find(m => m.id === folder.host_bot_id) : undefined
    const online = Boolean(folder.host_bot_id && (workspace.presence[folder.host_bot_id]?.online ?? bot?.online))
    const label = bot?.bot?.runtime_meta?.hostname ?? folder.host_name ?? bot?.display_name ?? '已绑定设备'
    return { online, label }
  }

  function toggleFolder(id: string) {
    if (collapsed[id]) delete collapsed[id]
    else collapsed[id] = true
    try { localStorage.setItem('chior-collapsed-folders', JSON.stringify(collapsed)) } catch { /* optional */ }
  }

  function go(channel: Channel) {
    workspace.select(channel.id)
    close()
  }

  $effect(() => statusMenu ? workspace.registerFloatingLayer(() => { statusMenu = false }) : undefined)

  function toggleStatusMenu() {
    statusDraft = workspace.user?.status_text ?? ''
    statusMenu = !statusMenu
  }

  async function savePresence(nextStatus?: PresenceStatus) {
    if (!workspace.user) return
    savingStatus = true
    try {
      const patch = profilePatchSchema.parse({
        presence_status: nextStatus ?? workspace.user.presence_status,
        status_text: statusDraft.trim(),
      })
      const updated = await api('/users/me', userSchema, 'PATCH', patch)
      workspace.user = updated
      if (workspace.directory[updated.id]) {
        workspace.directory[updated.id] = { ...workspace.directory[updated.id], ...updated }
      }
      statusMenu = false
    } catch (error) { workspace.report(error) }
    finally { savingStatus = false }
  }
</script>

{#snippet draftIndicator(id: string)}
  {#if hasDraft(id)}
    <span class="draft-indicator" title="有未发送的草稿" role="img" aria-label="有未发送的草稿">
      <PencilLine size={12} />
    </span>
  {/if}
{/snippet}

{#snippet unreadIndicator(room: Channel)}
  {#if room.muted}
    <span class="muted-icon" title="频道已静音" role="img" aria-label="频道已静音"><BellOff size={12} /></span>
  {/if}
  {#if (room.mention_count ?? 0) > 0}
    <span class="mention-badge" aria-label={`${room.mention_count} 条提及`}>@{(room.mention_count ?? 0) > 99 ? '99+' : room.mention_count}</span>
  {:else if room.unread_count > 0 && !room.muted}
    <span class="unread-dot" role="img" aria-label="有未读消息" title="有未读消息"></span>
  {/if}
{/snippet}

<aside class="sidebar" class:drawer-open={open} inert={blocked} aria-label="频道与文件夹">
  <header class="workspace-brand">
    <div class="brand-lockup">
      <span class="brand-mark" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
          <path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7A2.5 2.5 0 0 1 17.5 16H10l-4.5 4v-4A2.5 2.5 0 0 1 4 13.5z" />
          <path d="M9 10h6" />
        </svg>
      </span>
      <strong>ChiorIM</strong>
      <i class:online={workspace.connection === 'connected'} title={workspace.connection === 'connected' ? '实时连接中' : '重连中'}></i>
    </div>
    <button type="button" class="icon-button" title="添加文件夹分组" aria-label="添加文件夹分组"
      onclick={() => { close(); openNewFolder() }}>
      <FolderPlus size={16} />
    </button>
    <button type="button" class="icon-button mobile-only" aria-label="收起侧栏" title="收起侧栏" onclick={close}><X size={17} /></button>
  </header>

  <div class="sidebar-search">
    <button type="button" class="quick-jump" onclick={() => { close(); workspace.quickSwitchOpen = true }}>
      <Search size={13} />
      <span>快速切换</span>
      <kbd title={shortcuts.quickSwitch.label}>{shortcuts.quickSwitch.label.split(' / ')[0]}</kbd>
    </button>
    <button type="button" class="nav-room inbox-nav-btn" class:active={workspace.rightOpen && workspace.rightMode === 'inbox'}
      onclick={() => { close(); workspace.openRightPanel('inbox') }}>
      <span class="nav-room-icon"><Inbox size={14} /></span>
      <span class="nav-room-name">收件箱 · @提及 / 任务 / 闹钟</span>
      {#if workspace.unreadInboxCount > 0}
        <span class="mention-badge">{workspace.unreadInboxCount > 99 ? '99+' : workspace.unreadInboxCount}</span>
      {/if}
    </button>
    <div class="sidebar-filter-row">
      <button type="button" class="sidebar-chip" class:active={onlyUnread} onclick={() => { onlyUnread = !onlyUnread }}>
        <Filter size={11} /> 仅看未读
      </button>
      <button type="button" class="sidebar-chip" class:active={sortMode === 'recent'}
        onclick={() => { sortMode = sortMode === 'default' ? 'recent' : 'default' }}>
        <ArrowDownUp size={11} /> {sortMode === 'recent' ? '按活跃排序' : '默认排序'}
      </button>
    </div>
  </div>

  <nav class="channels-nav" aria-label="文件夹与频道列表">
    {#if starredRooms.length}
      <section class="nav-group">
        <div class="nav-heading folder-head">
          <span class="cat-toggle"><Star size={12} /> <span class="cat-label">星标置顶</span></span>
        </div>
        {#each starredRooms as room (room.id)}
          <button class="nav-room" class:active={workspace.activeId === room.id}
            class:has-unread={(room.mention_count ?? 0) > 0 || room.unread_count > 0 && !room.muted} class:is-muted={room.muted}
            type="button" data-nav-channel={room.id} onclick={() => go(room)}>
            <span class="nav-room-icon"><RoomIcon type={room.type} /></span>
            <span class="nav-room-main">
              <span class="nav-room-label">
                <span class="nav-room-name">{room.type === 'dm' ? room.dm_peer?.display_name ?? '私聊' : room.name}</span>
                {@render draftIndicator(room.id)}
              </span>
            </span>
            {@render unreadIndicator(room)}
          </button>
        {/each}
      </section>
    {/if}
    {#each workspace.workspaces as folder, index (folder.id)}
      {@const isOpen = !collapsed[folder.id]}
      {@const rooms = roomsFor(folder, index)}
      {@const unread = workspace.folderUnread(folder.id)}
      <section class="nav-group folder-group">
        <div class="nav-heading folder-head">
          <button type="button" class="cat-toggle" onclick={() => toggleFolder(folder.id)} aria-expanded={isOpen}
            title={folder.work_dir ? `${folder.name} · ${folder.work_dir}` : folder.name}>
            {#if isOpen}<ChevronDown size={12} />{:else}<ChevronRight size={12} />{/if}
            {#if folder.work_dir}
              <span class="folder-icon">
                {#if isOpen}<FolderOpen size={13} />{:else}<Folder size={13} />{/if}
              </span>
            {/if}
            <span class="cat-label">{folder.name}</span>
          </button>

          {#if !isOpen && unread > 0}
            <span class="unread">{unread > 99 ? '99+' : unread}</span>
          {/if}

          <div class="folder-head-actions">
            {#if canManageFolder(folder)}
              <button class="icon-button" type="button" aria-label={`编辑 ${folder.name}`} title="文件夹分组设置"
                onclick={() => { close(); openEditFolder(folder) }}>
                <Settings2 size={13} />
              </button>
            {/if}
            <button class="icon-button" type="button" aria-label={`在 ${folder.name} 新建频道`} title={`在「${folder.name}」下新建频道`}
              onclick={() => { close(); openNewChannel(folder.id) }}>
              <Plus size={14} />
            </button>
          </div>
        </div>

        {#if isOpen}
          {@const host = hostState(folder)}
          {#if folder.work_dir || host}
            <div class="folder-meta-row">
              {#if host}
                <span class="device-pill" class:online={host.online}
                  title={host.online ? `设备 ${host.label} 在线` : `设备 ${host.label} 当前离线，@Agent 任务将自动排队等待上线执行`}>
                  <i></i>{host.label}{host.online ? '' : ' · 离线'}
                </span>
              {/if}
              {#if folder.work_dir}
                <button type="button" class="folder-path-chip" title={`点击复制路径：${folder.work_dir}`}
                  onclick={() => void copyText(folder.work_dir!).then(() => workspace.toast('已复制文件夹路径', 'success'))}>
                  <span>{shortPath(folder.work_dir)}</span>
                  <Copy size={10} />
                </button>
              {/if}
            </div>
          {/if}

          {#each rooms as room (room.id)}
            <button class="nav-room" class:active={workspace.activeId === room.id}
              class:has-unread={(room.mention_count ?? 0) > 0 || room.unread_count > 0 && !room.muted} class:is-muted={room.muted}
              type="button" data-nav-channel={room.id} aria-current={workspace.activeId === room.id ? 'page' : undefined}
              title={room.effective_work_dir ? `#${room.name} · 📁 ${room.effective_work_dir}` : `#${room.name}`}
              onclick={() => go(room)}>
              <span class="nav-room-icon"><RoomIcon type={room.type} /></span>
              <span class="nav-room-main">
                <span class="nav-room-label">
                  <span class="nav-room-name">{room.name}</span>
                  {@render draftIndicator(room.id)}
                </span>
                {#if room.work_dir}<small class="sub-dir-tag">{room.work_dir}</small>{/if}
              </span>
              {@render unreadIndicator(room)}
            </button>
          {:else}
            <button class="nav-room empty-dm" type="button" onclick={() => { close(); openNewChannel(folder.id) }}>
              <Plus size={13} /> 新建频道
            </button>
          {/each}
        {/if}
      </section>
    {/each}

    {#if !hasBoundFolder}
      <button type="button" class="add-folder-cta" onclick={() => { close(); openNewFolder() }}>
        <FolderPlus size={14} />
        <span>添加项目文件夹分组</span>
      </button>
    {/if}

    <section class="nav-group dm-section">
      <div class="nav-heading folder-head">
        <button type="button" class="cat-toggle" onclick={() => { dmOpen = !dmOpen }}>
          {#if dmOpen}<ChevronDown size={12} />{:else}<ChevronRight size={12} />{/if}
          <span class="cat-label">私聊</span>
        </button>
        {#if !dmOpen && dmUnreadTotal > 0}
          <span class="unread">{dmUnreadTotal > 99 ? '99+' : dmUnreadTotal}</span>
        {/if}
        <div class="folder-head-actions">
          <button class="icon-button" type="button" aria-label="快速发起多人群聊" title="发起多人群聊（Group DM）" onclick={() => { close(); openGroupDmPicker() }}>
            <UsersRound size={13} />
          </button>
          <button class="icon-button" type="button" aria-label="发起私聊" title="发起私聊" onclick={() => { close(); openDmPicker() }}>
            <Plus size={14} />
          </button>
        </div>
      </div>

      {#if dmOpen}
        {#each dms as room (room.id)}
          {@const peerMember = workspace.allMembers.find(member => member.id === room.dm_peer?.id)}
          {@const peer = peerMember ?? room.dm_peer}
          <button class="nav-room dm-room" class:active={workspace.activeId === room.id}
            class:has-unread={(room.mention_count ?? 0) > 0 || room.unread_count > 0 && !room.muted} class:is-muted={room.muted}
            type="button" data-nav-channel={room.id} aria-current={workspace.activeId === room.id ? 'page' : undefined} onclick={() => go(room)}>
            {#if peer}
              <Avatar user={peer} size={24} online={workspace.presence[peer.id]?.online ?? workspace.directory[peer.id]?.online ?? false}
                status={peer.presence_status} />
            {:else}
              <span class="nav-room-icon"><RoomIcon type="dm" /></span>
            {/if}
            <span class="dm-meta">
              <span class="nav-room-label">
                <span class="nav-room-name">{peer?.display_name ?? '私聊'}</span>
                {@render draftIndicator(room.id)}
              </span>
              {#if hasDraft(room.id) && workspace.drafts.get(room.id)?.text.trim()}
                <small>{workspace.drafts.get(room.id)?.text.slice(0, 28)}</small>
              {:else if room.last_message_preview}
                <small>{room.last_message_preview}</small>
              {:else if peer?.status_text}
                <small>{peer.status_text}</small>
              {/if}
            </span>
            {#if peer?.kind === 'bot'}<span class="bot-tag">{peerMember?.bot?.mode === 'provider' ? 'BOT' : 'AGENT'}</span>{/if}
            {@render unreadIndicator(room)}
          </button>
        {/each}

        {#each quickBots as bot (bot.id)}
          <button class="nav-room dm-room" type="button" onclick={() => { close(); void workspace.dm(bot.id).catch(e => workspace.report(e)) }}>
            <Avatar user={bot} size={24} online={bot.online} />
            <span class="dm-meta">
              <span class="nav-room-name">{bot.display_name}</span>
              <small>{bot.bot?.mode !== 'provider' ? (bot.online ? (bot.bot?.runtime_meta?.driver ?? bot.bot?.driver_hint ?? 'agent') : '离线') : (bot.bot?.model ?? '模型')}</small>
            </span>
            <span class="bot-tag">{bot.bot?.mode === 'provider' ? 'BOT' : 'AGENT'}</span>
          </button>
        {/each}

        {#if !dms.length && !quickBots.length}
          <button class="nav-room empty-dm" type="button" onclick={() => { close(); openDmPicker() }}>
            <Plus size={13} /> 发起私聊
          </button>
        {/if}
      {/if}
    </section>

    {#if archivedRooms.length}
      <section class="nav-group">
        <div class="nav-heading folder-head">
          <button type="button" class="cat-toggle" onclick={() => { archivedOpen = !archivedOpen }}>
            {#if archivedOpen}<ChevronDown size={12} />{:else}<ChevronRight size={12} />{/if}
            <Archive size={12} />
            <span class="cat-label">已归档 ({archivedRooms.length})</span>
          </button>
        </div>
        {#if archivedOpen}
          {#each archivedRooms as room (room.id)}
            <button class="nav-room is-muted" class:active={workspace.activeId === room.id} class:has-unread={room.unread_count > 0 && !room.muted} type="button" data-nav-channel={room.id} onclick={() => go(room)}>
              <span class="nav-room-icon"><RoomIcon type={room.type} /></span>
              <span class="nav-room-label">
                <span class="nav-room-name">{room.name}</span>
                {@render draftIndicator(room.id)}
              </span>
              {@render unreadIndicator(room)}
            </button>
          {/each}
        {/if}
      </section>
    {/if}
  </nav>

  {#if workspace.user}
    <div class="sidebar-user-wrap">
      {#if statusMenu}
        <div class="status-popover" role="dialog" aria-label="在线状态">
          <div class="status-choices">
            {#each (['online', 'busy', 'away'] as const) as item}
              <button type="button" class="status-pill" class:active={workspace.user.presence_status === item}
                disabled={savingStatus} onclick={() => savePresence(item)}>
                <i style:background={PRESENCE_META[item].color}></i>
                {PRESENCE_META[item].label}
              </button>
            {/each}
          </div>
          <form class="status-input-row" onsubmit={(event) => { event.preventDefault(); void savePresence() }}>
            <input bind:value={statusDraft} maxlength={120} placeholder="自定义状态…" />
            <button type="submit" class="button primary compact" disabled={savingStatus}>保存</button>
          </form>
        </div>
      {/if}

      <div class="sidebar-user">
        <button class="profile-trigger" type="button" title="切换在线状态或签名" onclick={toggleStatusMenu}>
          <Avatar user={workspace.user} size={32} online={workspace.connection === 'connected'} status={workspace.user.presence_status} />
          <span>
            <strong>{workspace.user.display_name}</strong>
            <small>{workspace.user.status_text || PRESENCE_META[workspace.user.presence_status].label}</small>
          </span>
        </button>
        {#if workspace.totalUnread > 0}
          <button class="icon-button" type="button" title="全部标为已读" aria-label="全部标为已读"
            onclick={() => void workspace.readAll().catch(error => workspace.report(error))}>
            <CheckCheck size={15} />
          </button>
        {/if}
        <button class="icon-button" class:active-icon={workspace.rightOpen && workspace.rightMode === 'bookmarks'} type="button"
          title="收藏夹" aria-label="我的收藏夹" onclick={() => { close(); workspace.openRightPanel('bookmarks') }}>
          <Bookmark size={15} />
        </button>
        <button class="icon-button" type="button" title="设置中心" aria-label="设置中心"
          onclick={() => { close(); statusMenu = false; void workspace.openSettings() }}>
          <Settings size={16} />
        </button>
      </div>
    </div>
  {/if}
</aside>
