<script lang="ts">
  import { onMount } from 'svelte'
  import {
    Activity, AtSign, Bell, BellOff, Bookmark, BookOpen, Code2, FolderOpen, GitBranch, Inbox, Layers, LayoutGrid, List, Menu, MessageSquare, MessageSquarePlus,
    PanelRightClose, PanelRightOpen, Pin, Plus, RotateCcw, Search, Settings2, Star, Terminal as TerminalIcon, UsersRound, X,
  } from 'lucide-svelte'
  import type { Attachment, Workspace as FolderGroup } from '@chiorim/shared'
  import { copyText, errorText } from '$lib/api'
  import { shortPath } from '$lib/format'
  import { PRESENCE_META } from '$lib/presets'
  import type { Workspace } from '$lib/stores/workspace.svelte'
  import Avatar from './Avatar.svelte'
  import Sidebar from './Sidebar.svelte'
  import RoomIcon from './RoomIcon.svelte'
  import MessageFeed from './MessageFeed.svelte'
  import BoardView from './BoardView.svelte'
  import Composer from './Composer.svelte'
  import MemberList from './MemberList.svelte'
  import RightDrawerContent from './RightDrawerContent.svelte'
  import UserPopover from './UserPopover.svelte'
  import {
    idlePrefetch, loadForwardModal, loadImageLightbox, loadPollModal, loadSearchModal,
    loadSettingsCenter, warmIdle,
  } from '$lib/lazy'
  import Dialog from './Dialog.svelte'
  import Channels from '$lib/dialogs/Channels.svelte'
  import WorkspaceEditor from '$lib/dialogs/WorkspaceEditor.svelte'

  type Modal = 'new-channel' | 'dm' | 'group-dm' | 'channel-settings' | 'member' | 'attachment' | 'new-folder' | 'edit-folder'

  let { workspace }: { workspace: Workspace } = $props()
  let modal = $state<Modal | null>(null)
  let memberId = $state('')
  let targetFolderId = $state('')
  let editingFolder = $state<FolderGroup | null>(null)
  let previewFile = $state<Attachment | null>(null)
  let drawer = $state(false)
  let rightOpen = $state(true)
  let mobileRight = $state(false)
  let boardCardMode = $state(true)
  let dmSearch = $state('')
  let groupDmName = $state('')
  let groupDmIds = $state<string[]>([])
  let pinBannerDismissed = $state<Record<string, boolean>>({})
  let pinBannerIdx = $state(0)
  let actionError = $state('')
  let actionBusy = $state(false)
  // 懒加载失败后的重试计数：递增会让对应 {#await} 重新求值。
  let lazyRetry = $state(0)

  onMount(() => {
    warmIdle(idlePrefetch)
    const onSettingsHash = () => { void workspace.readSettingsHash() }
    onSettingsHash()
    window.addEventListener('hashchange', onSettingsHash)
    return () => window.removeEventListener('hashchange', onSettingsHash)
  })

  const channel = $derived(workspace.active)
  const canManage = $derived(Boolean(workspace.user?.is_admin || workspace.user?.id === channel?.created_by || workspace.hasPerm('manage_channel', channel)))
  const peer = $derived(channel?.dm_peer ? workspace.allMembers.find(member => member.id === channel?.dm_peer?.id) ?? channel.dm_peer : null)
  const channelTitle = $derived(channel?.type === 'dm' ? peer?.display_name ?? '私聊' : channel?.name ?? '')
  const thread = $derived(workspace.threadId)
  const showingSpecialRight = $derived(workspace.rightMode !== 'members')
  const showingWorkbench = $derived(
    workspace.rightMode === 'code' || workspace.rightMode === 'git' || workspace.rightMode === 'terminal' || workspace.rightMode === 'artifacts',
  )
  const channelWorkspace = $derived(channel?.workspace_id ? workspace.workspaces.find(ws => ws.id === channel.workspace_id) : undefined)
  const canUseWorkbench = $derived(Boolean(channel?.effective_work_dir && workspace.hasPerm('use_workbench', channel)))
  const canOpenTerminal = $derived(Boolean(channel?.effective_work_dir && !channelWorkspace?.host_bot_id && workspace.hasPerm('use_terminal', channel)))
  const activeRunsInChannel = $derived(channel ? (workspace.channelActivity[channel.id] ?? []) : [])
  const currentPinBanner = $derived(channel && !pinBannerDismissed[channel.id] && workspace.pins.length ? workspace.pins[pinBannerIdx % workspace.pins.length] : null)
  const recallBanner = $derived(
    workspace.recalledDraft && channel && workspace.recalledDraft.channelId === channel.id && Date.now() - workspace.recalledDraft.at < 120_000
      ? workspace.recalledDraft : null,
  )
  const openRight = $derived(rightOpen || showingSpecialRight)
  const selectedMember = $derived(workspace.allMembers.find(member => member.id === memberId))
  const dmCandidates = $derived(workspace.members.filter(member => {
    if (member.id === workspace.user?.id) return false
    const query = dmSearch.trim().replace(/^@/, '').toLowerCase()
    return member.username.includes(query) || member.display_name.toLowerCase().includes(query)
  }))

  const rightTitle = $derived({
    members: '频道成员',
    thread: 'Thread',
    pins: '置顶消息',
    files: '频道文件',
    bookmarks: '收藏夹',
    code: '代码预览',
    git: 'Git Diff',
    terminal: '频道终端',
    memory: '共享记忆',
    artifacts: 'Artifacts 画布',
    inbox: '收件箱',
  }[workspace.rightMode])

  function openModal(next: Modal) {
    dmSearch = ''
    actionError = ''
    drawer = false
    modal = next
  }
  function closeModal() { modal = null; previewFile = null; editingFolder = null; targetFolderId = ''; actionError = '' }
  function openMember(id: string) { memberId = id; openModal('member') }
  function openNewChannel(folderId?: string) {
    targetFolderId = folderId ?? channel?.workspace_id ?? workspace.workspaces[0]?.id ?? ''
    openModal('new-channel')
  }
  function openEditFolder(folder: FolderGroup) {
    editingFolder = folder
    openModal('edit-folder')
  }
  function preview(file: Attachment) { previewFile = file; openModal('attachment') }

  function closeRight() {
    if (workspace.rightMode !== 'members') workspace.openRightPanel('members')
    else rightOpen = false
    mobileRight = false
  }

  function toggleRightMode(mode: Workspace['rightMode']) {
    if (workspace.rightMode === mode && openRight) {
      if (mode === 'members') rightOpen = false
      else workspace.openRightPanel('members')
      mobileRight = false
      return
    }
    rightOpen = true
    mobileRight = true
    workspace.openRightPanel(mode)
  }

  function toggleRight() {
    if (window.matchMedia('(max-width: 900px)').matches) {
      if (mobileRight || showingSpecialRight) closeRight()
      else mobileRight = true
    } else if (showingSpecialRight) {
      workspace.openRightPanel('members')
    } else {
      rightOpen = !rightOpen
    }
  }

  async function launchDm(id: string) {
    actionBusy = true
    actionError = ''
    try { await workspace.dm(id); closeModal(); mobileRight = false }
    catch (failure) { actionError = errorText(failure) }
    finally { actionBusy = false }
  }

  async function launchGroupDm(event: SubmitEvent) {
    event.preventDefault()
    if (groupDmIds.length < 2) return
    actionBusy = true
    actionError = ''
    try {
      await workspace.startGroupDm(groupDmIds, groupDmName)
      groupDmIds = []
      groupDmName = ''
      closeModal()
      mobileRight = false
    } catch (failure) { actionError = errorText(failure) }
    finally { actionBusy = false }
  }

  function cycleNotify(ch: NonNullable<typeof channel>) {
    const order = ['all', 'mentions', 'mute'] as const
    const cur = ch.notify_level ?? (ch.muted ? 'mute' : 'all')
    const next = order[(order.indexOf(cur) + 1) % order.length]
    void workspace.setNotifyLevel(ch.id, next).catch(e => workspace.report(e))
  }

  function restoreRecalled() {
    if (!recallBanner) return
    const key = recallBanner.threadId ? `${recallBanner.channelId}/${recallBanner.threadId}` : recallBanner.channelId
    workspace.saveDraft(key, { text: recallBanner.text, attachments: [] })
    workspace.recalledDraft = null
  }
</script>

<div class="discord-shell" class:right-hidden={!openRight} class:has-thread={showingSpecialRight} class:has-workbench={showingWorkbench}>
  <Sidebar {workspace} open={drawer} close={() => { drawer = false }}
    openNewFolder={() => openModal('new-folder')}
    {openEditFolder}
    {openNewChannel}
    openDmPicker={() => openModal('dm')}
    openGroupDmPicker={() => { groupDmIds = []; groupDmName = ''; openModal('group-dm') }} />

  {#if drawer}
    <button class="drawer-shade left-shade" type="button" aria-label="收起侧栏" onclick={() => { drawer = false }}></button>
  {/if}

  <main class="chat-main">
    <header class="chat-header">
      <button class="icon-button mobile-only" type="button" aria-label="打开频道列表" onclick={() => { drawer = true }}>
        <Menu size={20} />
      </button>

      {#if channel}
        {#if peer}
          <Avatar user={peer} size={28} online={workspace.presence[peer.id]?.online ?? workspace.directory[peer.id]?.online ?? false}
            status={peer.presence_status} />
        {:else}
          <span class="room-icon"><RoomIcon type={channel.type} size={18} /></span>
        {/if}

        <div class="channel-title">
          <h1>
            <span>{channelTitle}</span>
            {#if peer?.kind === 'bot'}<span class="bot-tag">BOT</span>{/if}
          </h1>
          {#if channel.effective_work_dir}
            <button type="button" class="header-dir-pill" title={`Agent 执行目录：${channel.effective_work_dir}（点击复制）`}
              onclick={() => void copyText(channel.effective_work_dir!).then(() => workspace.toast('已复制目录路径', 'success'))}>
              <FolderOpen size={12} />
              <span>{shortPath(channel.effective_work_dir)}</span>
            </button>
          {/if}
          {#if channel.topic}
            <p title={channel.topic}>{channel.topic}</p>
          {:else if peer}
            <p>@{peer.username}{peer.status_text ? ` · ${peer.status_text}` : ''}</p>
          {/if}
        </div>

        <div class="header-actions">
          {#if canUseWorkbench}
            <button type="button" class="icon-button" class:active-icon={workspace.rightMode === 'code'}
              title="代码文件树与预览" aria-label="代码预览" onclick={() => toggleRightMode('code')}>
              <Code2 size={16} />
            </button>
            <button type="button" class="icon-button" class:active-icon={workspace.rightMode === 'git'}
              title="Git 状态与 Diff" aria-label="Git Diff" onclick={() => toggleRightMode('git')}>
              <GitBranch size={16} />
            </button>
            {#if canOpenTerminal}
              <button type="button" class="icon-button" class:active-icon={workspace.rightMode === 'terminal'}
                title="频道内嵌终端" aria-label="频道终端" onclick={() => toggleRightMode('terminal')}>
                <TerminalIcon size={16} />
              </button>
            {/if}
          {/if}

          <button type="button" class="icon-button" class:active-icon={workspace.rightMode === 'memory'}
            title="工作区/频道共享记忆" aria-label="共享记忆" onclick={() => toggleRightMode('memory')}>
            <BookOpen size={16} />
          </button>

          <button type="button" class="icon-button" class:active-icon={workspace.rightMode === 'artifacts'}
            title="Live Artifacts 画布预览" aria-label="Artifacts 画布" onclick={() => toggleRightMode('artifacts')}>
            <Layers size={16} />
          </button>

          {#if channel.type === 'board'}
            <button type="button" class="icon-button" class:active-icon={boardCardMode}
              title={boardCardMode ? '切换为聊天流' : '切换为卡片墙'}
              onclick={() => { boardCardMode = !boardCardMode }}>
              {#if boardCardMode}<List size={17} />{:else}<LayoutGrid size={17} />{/if}
            </button>
          {/if}

          <button type="button" class="icon-button badge-button" class:active-icon={workspace.rightMode === 'pins'}
            title="置顶消息" aria-label="置顶消息" onclick={() => toggleRightMode('pins')}>
            <Pin size={16} />
            {#if channel.pinned_count > 0}<span>{channel.pinned_count}</span>{/if}
          </button>

          <button type="button" class="icon-button" class:active-icon={workspace.rightMode === 'files'}
            title="频道文件" aria-label="频道文件" onclick={() => toggleRightMode('files')}>
            <FolderOpen size={16} />
          </button>

          <button type="button" class="icon-button" class:active-icon={Boolean(channel.starred)}
            title={channel.starred ? '取消星标置顶' : '星标置顶频道'} aria-label="星标频道"
            onclick={() => void workspace.toggleStar(channel.id).catch(e => workspace.report(e))}>
            <Star size={16} />
          </button>

          <button type="button" class="icon-button"
            title={channel.notify_level === 'mute' || channel.muted ? '当前：已静音（点击切到全部提醒）' : channel.notify_level === 'mentions' ? '当前：仅 @我提醒（点击切到静音）' : '当前：全部消息提醒（点击切到仅 @我）'}
            aria-label="切换通知级别"
            onclick={() => cycleNotify(channel)}>
            {#if channel.notify_level === 'mute' || channel.muted}<BellOff size={16} />
            {:else if channel.notify_level === 'mentions'}<AtSign size={16} />
            {:else}<Bell size={16} />{/if}
          </button>

          <button type="button" class="icon-button" title="搜索频道消息" aria-label="搜索此频道消息"
            onclick={() => workspace.openSearch(channel.id)}>
            <Search size={16} />
          </button>

          {#if channel.type !== 'dm'}
            <button type="button" class="icon-button" title="频道设置与权限" aria-label="频道设置"
              onclick={() => { void workspace.loadMembers(channel.id, true); openModal('channel-settings') }}>
              <Settings2 size={16} />
            </button>
          {/if}

          <button type="button" class="icon-button right-toggle" title="切换成员栏" aria-label="切换右侧栏" onclick={toggleRight}>
            {#if openRight}<PanelRightClose size={17} class="desktop-panel-icon" />{:else}<PanelRightOpen size={17} class="desktop-panel-icon" />{/if}
            <UsersRound size={17} class="mobile-panel-icon" />
          </button>
        </div>
      {:else}
        <div class="channel-title"><h1>ChiorIM</h1></div>
      {/if}
    </header>

    {#if currentPinBanner && channel}
      <div class="pinned-banner">
        <Pin size={13} />
        <button type="button" class="pinned-banner-text"
          onclick={() => void workspace.jumpToMessage(channel.id, currentPinBanner.id, currentPinBanner.thread_root_id)}>
          <strong>{currentPinBanner.webhook_name ?? currentPinBanner.author.display_name}：</strong>
          <span>{currentPinBanner.content.replace(/\s+/g, ' ').slice(0, 120) || '[附件消息]'}</span>
        </button>
        {#if workspace.pins.length > 1}
          <button type="button" class="choice-quick" onclick={() => { pinBannerIdx = (pinBannerIdx + 1) % workspace.pins.length }}>
            {(pinBannerIdx % workspace.pins.length) + 1}/{workspace.pins.length}
          </button>
        {/if}
        <button type="button" class="icon-button" title="收起置顶条" onclick={() => { pinBannerDismissed = { ...pinBannerDismissed, [channel.id]: true } }}>
          <X size={13} />
        </button>
      </div>
    {/if}

    {#if activeRunsInChannel.length}
      <div class="activity-banner" role="status">
        <Activity size={13} />
        <span>
          {#each activeRunsInChannel as act, idx (act.bot_id)}
            {#if idx > 0} · {/if}
            <strong>{act.bot_name}</strong> 正在为 {act.triggered_by} 执行{act.queued ? `（排队 +${act.queued}）` : ''}
          {/each}
        </span>
      </div>
    {/if}

    {#if recallBanner}
      <div class="recall-banner" role="status">
        <span>已撤回消息</span>
        <button type="button" class="button quiet compact" onclick={restoreRecalled}><RotateCcw size={12} /> 重新编辑</button>
        <button type="button" class="icon-button" onclick={() => { workspace.recalledDraft = null }}><X size={13} /></button>
      </div>
    {/if}

    {#if channel}
      {#key channel.id}
        {#if channel.type === 'board' && boardCardMode}
          <BoardView {workspace} {channel} {preview} />
        {:else}
          <MessageFeed {workspace} {channel} {preview} />
        {/if}
        <Composer {workspace} channel={channel.id}
          placeholder={channel.type === 'board' ? '写一条留言…' : channel.type === 'dm' ? `消息 @${peer?.username ?? ''}` : `发送消息到 #${channelTitle}`}
          {preview} />
      {/key}
    {:else}
      <div class="workspace-empty">
        <MessageSquare size={26} />
        <h2>选择一个频道或添加文件夹分组开始协作</h2>
        <button class="button primary" type="button" onclick={() => openNewChannel()}><Plus size={15} /> 新建频道</button>
      </div>
    {/if}
  </main>

  {#if channel}
    {#if mobileRight || showingSpecialRight}
      <button type="button" class="drawer-shade right-shade" aria-label="收起右栏" onclick={closeRight}></button>
    {/if}
    <aside class="right-panel" class:desktop-visible={openRight} class:mobile-visible={mobileRight || showingSpecialRight} aria-label={rightTitle}>
      <header class="panel-header">
        <div>
          {#if workspace.rightMode === 'thread'}<MessageSquare size={15} />
          {:else if workspace.rightMode === 'pins'}<Pin size={15} />
          {:else if workspace.rightMode === 'files'}<FolderOpen size={15} />
          {:else if workspace.rightMode === 'bookmarks'}<Bookmark size={15} />
          {:else if workspace.rightMode === 'code'}<Code2 size={15} />
          {:else if workspace.rightMode === 'git'}<GitBranch size={15} />
          {:else if workspace.rightMode === 'terminal'}<TerminalIcon size={15} />
          {:else if workspace.rightMode === 'memory'}<BookOpen size={15} />
          {:else if workspace.rightMode === 'artifacts'}<Layers size={15} />
          {:else if workspace.rightMode === 'inbox'}<Inbox size={15} />
          {:else}<UsersRound size={15} />{/if}
          <h2>{rightTitle}</h2>
          {#if workspace.rightMode === 'members'}<span class="panel-count">{channel.member_count}</span>{/if}
        </div>
        <button class="icon-button" type="button" aria-label="关闭右栏" title="关闭" onclick={closeRight}><X size={16} /></button>
      </header>

      {#if workspace.rightMode === 'thread' && thread}
        {#key thread}
          <MessageFeed {workspace} {channel} {thread} {preview} />
          <Composer {workspace} channel={channel.id} {thread} placeholder="回复 Thread…" {preview} />
        {/key}
      {:else if workspace.rightMode === 'members'}
        <MemberList members={workspace.roomMembers} open={openMember} />
      {:else}
        <RightDrawerContent {workspace} {channel} {canManage} {preview} />
      {/if}
    </aside>
  {/if}
</div>

{#if workspace.settingsTab}
  {#await loadSettingsCenter(lazyRetry)}
    <div class="lazy-overlay"><div class="lazy-card settings-size"><span class="spinner"></span> 正在加载设置中心…</div></div>
  {:then m}
    {@const LazySettings = m.default}
    <LazySettings {workspace} />
  {:catch}
    <div class="lazy-overlay"><div class="lazy-card modal-size">
      <span>设置中心加载失败</span>
      <button type="button" class="button quiet compact" onclick={() => { lazyRetry += 1 }}>重试</button>
      <button type="button" class="button quiet compact" onclick={() => void workspace.closeSettings()}>关闭</button>
    </div></div>
  {/await}
{/if}

{#if workspace.searchOpen}
  {#await loadSearchModal(lazyRetry)}
    <div class="lazy-overlay"><div class="lazy-card search-size"><span class="spinner"></span> 正在加载搜索…</div></div>
  {:then m}
    {@const LazySearch = m.default}
    <LazySearch {workspace} close={() => { workspace.searchOpen = false }} />
  {:catch}
    <div class="lazy-overlay"><div class="lazy-card modal-size">
      <span>搜索加载失败</span>
      <button type="button" class="button quiet compact" onclick={() => { lazyRetry += 1 }}>重试</button>
      <button type="button" class="button quiet compact" onclick={() => { workspace.searchOpen = false }}>关闭</button>
    </div></div>
  {/await}
{/if}

{#if workspace.forwardIds?.length}
  {#await loadForwardModal(lazyRetry)}
    <div class="lazy-overlay"><div class="lazy-card modal-size"><span class="spinner"></span> 正在加载转发…</div></div>
  {:then m}
    {@const LazyForward = m.default}
    <LazyForward {workspace} messageIds={workspace.forwardIds} close={() => { workspace.forwardIds = null }} />
  {:catch}
    <div class="lazy-overlay"><div class="lazy-card modal-size">
      <span>转发面板加载失败</span>
      <button type="button" class="button quiet compact" onclick={() => { lazyRetry += 1 }}>重试</button>
      <button type="button" class="button quiet compact" onclick={() => { workspace.forwardIds = null }}>关闭</button>
    </div></div>
  {/await}
{/if}

{#if modal}
  {#key modal}
    <Dialog
      title={modal === 'attachment' ? (previewFile?.name ?? '图片预览')
        : modal === 'new-folder' ? '添加文件夹分组'
        : modal === 'edit-folder' ? `文件夹设置 · ${editingFolder?.name ?? ''}`
        : modal === 'new-channel' ? '新建频道'
        : modal === 'channel-settings' ? `频道设置 · #${channel?.name ?? ''}`
        : modal === 'group-dm' ? '快速发起多人群聊'
        : modal === 'dm' ? '发起私聊' : '成员资料'}
      close={closeModal}
      wide={['channel-settings', 'attachment', 'new-folder', 'edit-folder'].includes(modal)}>
      {#if modal === 'new-folder'}
        <WorkspaceEditor {workspace} close={closeModal} />
      {:else if modal === 'edit-folder' && editingFolder}
        <WorkspaceEditor {workspace} initial={editingFolder} close={closeModal} />
      {:else if modal === 'new-channel'}
        <Channels {workspace} defaultWorkspaceId={targetFolderId} close={closeModal} />
      {:else if modal === 'channel-settings' && channel}
        <Channels {workspace} room={channel} close={closeModal} />
      {:else if modal === 'group-dm'}
        <form class="stack-form" onsubmit={launchGroupDm}>
          <label>群聊名称（可选，留空自动用成员名拼接）
            <input bind:value={groupDmName} maxlength={100} placeholder="例如：需求快速对齐小群" />
          </label>
          <fieldset class="choice-list">
            <legend>选择 2 位及以上队友或 Bot（已选 {groupDmIds.length}）</legend>
            <div class="choice-scroll">
              {#each dmCandidates as person (person.id)}
                <label class="check-row">
                  <input type="checkbox" value={person.id} bind:group={groupDmIds} />
                  <Avatar user={person} size={22} online={person.online} />
                  <span>{person.display_name} <small>@{person.username}</small></span>
                  {#if person.kind === 'bot'}<span class="bot-tag">BOT</span>{/if}
                </label>
              {/each}
            </div>
          </fieldset>
          {#if actionError}<p class="form-error" role="alert">{actionError}</p>{/if}
          <div class="dialog-actions">
            <button type="button" class="button quiet" onclick={closeModal}>取消</button>
            <button type="submit" class="button primary" disabled={actionBusy || groupDmIds.length < 2}>开始群聊</button>
          </div>
        </form>
      {:else if modal === 'attachment' && previewFile}
        <div class="lightbox">
          <img src={previewFile.url} alt={previewFile.name} />
          <a class="button quiet" href={previewFile.url} download={previewFile.name}>下载原图</a>
        </div>
      {:else if modal === 'dm'}
        <label class="search-field">
          <Search size={16} />
          <input bind:value={dmSearch} placeholder="搜索好友或 Bot（名称 / @username）" aria-label="搜索成员" />
        </label>
        {#if actionError}<p class="form-error" role="alert">{actionError}</p>{/if}
        <div class="dm-picker">
          {#each dmCandidates as person (person.id)}
            <button class="member-row" type="button" disabled={actionBusy} onclick={() => launchDm(person.id)}>
              <Avatar user={person} size={34} online={person.online} status={person.presence_status} />
              <span class="member-text">
                <strong>{person.display_name}{#if person.kind === 'bot'}<span class="bot-tag">BOT</span>{/if}</strong>
                <small>@{person.username}{person.status_text ? ` · ${person.status_text}` : ''}</small>
              </span>
              <MessageSquarePlus size={16} class="dm-picker-icon" />
            </button>
          {:else}
            <p class="muted">没有匹配的成员。</p>
          {/each}
        </div>
      {:else if modal === 'member'}
        {#if selectedMember}
          <div class="profile-detail">
            <Avatar user={selectedMember} size={58} online={selectedMember.online} status={selectedMember.presence_status} />
            <div>
              <h3>
                {selectedMember.display_name}
                {#if selectedMember.kind === 'bot'}<span class="bot-tag">{selectedMember.bot?.mode === 'provider' ? 'BOT' : 'AGENT'}</span>{/if}
                {#if selectedMember.is_admin}<span class="bot-tag admin-tag">ADMIN</span>{/if}
              </h3>
              <p class="muted">
                @{selectedMember.username} · {selectedMember.online ? PRESENCE_META[selectedMember.presence_status].label : '离线'}
              </p>
              {#if selectedMember.status_text}<p class="status-quote">{selectedMember.status_text}</p>{/if}
            </div>
          </div>
          <p class="profile-bio">{selectedMember.bio || '暂无简介。'}</p>
          {#if selectedMember.bot?.model}<p class="muted">模型：{selectedMember.bot.model}</p>{/if}
          {#if selectedMember.bot?.runtime_meta}
            <p class="muted break-text">运行环境：{selectedMember.bot.runtime_meta.driver} · {selectedMember.bot.runtime_meta.cwd ?? selectedMember.bot.runtime_meta.hostname}</p>
          {/if}
          {#if actionError}<p class="form-error" role="alert">{actionError}</p>{/if}
          {#if selectedMember.id !== workspace.user?.id && !selectedMember.disabled}
            <div class="dialog-actions">
              <button class="button primary" type="button" disabled={actionBusy} onclick={() => launchDm(selectedMember.id)}>
                <MessageSquarePlus size={15} /> 发起私聊
              </button>
            </div>
          {/if}
        {:else}
          <p class="muted">成员已离开。</p>
        {/if}
      {/if}
    </Dialog>
  {/key}
{/if}

{#if workspace.lightbox}
  {#await loadImageLightbox(lazyRetry)}
    <div class="lazy-overlay"><div class="lazy-card modal-size"><span class="spinner"></span> 正在加载预览…</div></div>
  {:then m}
    {@const LazyLightbox = m.default}
    <LazyLightbox images={workspace.lightbox.images} index={workspace.lightbox.index} onClose={() => { workspace.lightbox = null }} />
  {:catch}
    <div class="lazy-overlay"><div class="lazy-card modal-size">
      <span>图片预览加载失败</span>
      <button type="button" class="button quiet compact" onclick={() => { lazyRetry += 1 }}>重试</button>
      <button type="button" class="button quiet compact" onclick={() => { workspace.lightbox = null }}>关闭</button>
    </div></div>
  {/await}
{/if}

<UserPopover {workspace} />

{#if workspace.pollModalOpen && channel}
  {#await loadPollModal(lazyRetry)}
    <div class="lazy-overlay"><div class="lazy-card modal-size"><span class="spinner"></span> 正在加载投票…</div></div>
  {:then m}
    {@const LazyPoll = m.default}
    <LazyPoll {workspace} channelId={channel.id} threadRootId={workspace.threadId} close={() => { workspace.pollModalOpen = false }} />
  {:catch}
    <div class="lazy-overlay"><div class="lazy-card modal-size">
      <span>投票面板加载失败</span>
      <button type="button" class="button quiet compact" onclick={() => { lazyRetry += 1 }}>重试</button>
      <button type="button" class="button quiet compact" onclick={() => { workspace.pollModalOpen = false }}>关闭</button>
    </div></div>
  {/await}
{/if}
