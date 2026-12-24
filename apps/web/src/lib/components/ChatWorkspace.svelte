<script lang="ts">
  import { onMount, tick } from 'svelte'
  import {
    Activity, ArrowLeft, AtSign, Bell, BellOff, Bookmark, BookOpen, ChevronDown, Code2, FolderOpen, GitBranch, Inbox, Layers,
    LayoutGrid, List, Maximize2, Minimize2, Menu as MenuIcon, MessageSquare, MessageSquarePlus, MoreHorizontal, PanelLeft,
    Pin, Plus, RotateCcw, Search, Settings2, Star, Terminal as TerminalIcon, UsersRound, X,
  } from 'lucide-svelte'
  import type { Attachment, NotifyLevel, Workspace as FolderGroup } from '@chiorim/shared'
  import { errorText } from '$lib/api'
  import ProjectBar from './ProjectBar.svelte'
  import WorkbenchResize from './WorkbenchResize.svelte'
  import { PRESENCE_META } from '$lib/presets'
  import { isEditingTarget, matchesShortcut, shortcuts } from '$lib/shortcuts'
  import { scopeKey } from '$lib/stores/workspace.svelte'
  import type { RightPanelMode, Workspace } from '$lib/stores/workspace.svelte'
  import Avatar from './Avatar.svelte'
  import Sidebar from './Sidebar.svelte'
  import RoomIcon from './RoomIcon.svelte'
  import MessageFeed from './MessageFeed.svelte'
  import BoardView from './BoardView.svelte'
  import Composer from './Composer.svelte'
  import ConnectionBanner from './ConnectionBanner.svelte'
  import EmptyState from './EmptyState.svelte'
  import MemberList from './MemberList.svelte'
  import RightDrawerContent from './RightDrawerContent.svelte'
  import UserPopover from './UserPopover.svelte'
  import {
    idlePrefetch, loadDeviceCenter, loadForwardModal, loadImageLightbox, loadPollModal, loadSearchModal,
    loadQuickSwitcher, loadSettingsCenter, loadShortcutsHelp, warmIdle,
  } from '$lib/lazy'
  import Dialog from './Dialog.svelte'
  import LazyOverlay from './LazyOverlay.svelte'
  import Menu from './Menu.svelte'
  import type { MenuItem } from './Menu.svelte'
  import Channels from '$lib/dialogs/Channels.svelte'
  import WorkspaceEditor from '$lib/dialogs/WorkspaceEditor.svelte'

  type Modal = 'new-channel' | 'dm' | 'group-dm' | 'channel-settings' | 'member' | 'attachment' | 'new-folder' | 'edit-folder' | 'notifications'
  const notifyOptions = [
    { id: 'all', label: '全部消息', icon: Bell },
    { id: 'mentions', label: '仅 @我', icon: AtSign },
    { id: 'mute', label: '静音', icon: BellOff },
  ] satisfies { id: NotifyLevel; label: string; icon: typeof Bell }[]

  const panels = [
    { id: 'members', label: '频道成员', icon: UsersRound },
    { id: 'thread', label: 'Thread', icon: MessageSquare },
    { id: 'pins', label: '置顶消息', icon: Pin },
    { id: 'bookmarks', label: '收藏夹', icon: Bookmark },
    { id: 'code', label: '代码', icon: Code2, hint: '浏览频道工作目录的文件' },
    { id: 'git', label: 'Git 改动', icon: GitBranch, hint: '查看未提交的 diff' },
    { id: 'terminal', label: '终端', icon: TerminalIcon, hint: '在工作目录打开终端' },
    { id: 'memory', label: '共享记忆', icon: BookOpen },
    { id: 'artifacts', label: 'Artifacts 画布', icon: Layers },
    { id: 'files', label: '频道文件', icon: FolderOpen },
    { id: 'inbox', label: '收件箱', icon: Inbox },
  ] satisfies Array<{ id: RightPanelMode; label: string; icon: typeof Bell; hint?: string }>

  let { workspace }: { workspace: Workspace } = $props()
  let modal = $state<Modal | null>(null)
  let memberId = $state('')
  let deviceCenter = $state<string | null>(null)
  let newProjectHost = $state('')
  let targetFolderId = $state('')
  let editingFolder = $state<FolderGroup | null>(null)
  let previewFile = $state<Attachment | null>(null)
  let drawer = $state(false)
  let drawerTrigger = $state<HTMLButtonElement>()
  let compact = $state(false)
  let composer = $state<Composer>()
  let shell = $state<HTMLDivElement>()
  let lastThreadReply: { channelId: string; threadId: string } | undefined
  let narrow = $state(false)
  let membersToggle = $state<HTMLButtonElement>()
  let pinsToggle = $state<HTMLButtonElement>()
  let mobileRightBack = $state<HTMLButtonElement>()
  let boardCardMode = $state(true)
  let dmSearch = $state('')
  let groupDmName = $state('')
  let groupDmIds = $state<string[]>([])
  let pinBannerDismissed = $state<Record<string, boolean>>({})
  let pinBannerIdx = $state(0)
  let actionError = $state('')
  let actionBusy = $state(false)

  onMount(() => {
    warmIdle(idlePrefetch)
    const onSettingsHash = () => { void workspace.settings.readHash() }
    const media = window.matchMedia('(max-width: 900px)')
    const phone = window.matchMedia('(max-width: 680px)')
    const closeDrawer = () => { drawer = false }
    phone.addEventListener('change', closeDrawer)
    const syncWidth = (event?: MediaQueryListEvent) => {
      narrow = media.matches
      if (!narrow) drawer = false
      else workspace.rightMobileOpen = Boolean(event && workspace.rightOpen)
    }
    syncWidth()
    onSettingsHash()
    media.addEventListener('change', syncWidth)
    window.addEventListener('hashchange', onSettingsHash)
    window.addEventListener('keydown', onWorkspaceKey)
    return () => {
      media.removeEventListener('change', syncWidth)
      phone.removeEventListener('change', closeDrawer)
      window.removeEventListener('hashchange', onSettingsHash)
      window.removeEventListener('keydown', onWorkspaceKey)
    }
  })

  const channel = $derived(workspace.active)
  const canManage = $derived(Boolean(workspace.user?.is_admin || workspace.user?.id === channel?.created_by || workspace.hasPerm('manage_channel', channel)))
  const peer = $derived(channel?.dm_peer ? workspace.allMembers.find(member => member.id === channel?.dm_peer?.id) ?? channel.dm_peer : null)
  const channelTitle = $derived(channel?.type === 'dm' ? peer?.display_name ?? channel.name ?? '私聊' : channel?.name ?? '')
  const thread = $derived(workspace.threadId)
  const showingSpecialRight = $derived(workspace.rightOpen && workspace.rightMode !== 'members')
  const sourcePanel = $derived(workspace.rightMode === 'code' || workspace.rightMode === 'git')
  const openRight = $derived(narrow ? workspace.rightMobileOpen : workspace.rightOpen)
  const wideWorkbench = $derived(openRight && sourcePanel && workspace.workbench.wide && !narrow)
  const sidebarHidden = $derived(compact || wideWorkbench)
  const showingWorkbench = $derived(
    workspace.rightOpen && (workspace.rightMode === 'code' || workspace.rightMode === 'git' || workspace.rightMode === 'terminal' || workspace.rightMode === 'artifacts'),
  )
  const activeRunsInChannel = $derived(channel ? (workspace.channelActivity[channel.id] ?? []) : [])
  const visiblePins = $derived(workspace.pins.filter(item => !workspace.pendingDeleteIds.has(item.id)))
  const currentPinBanner = $derived(channel && !pinBannerDismissed[channel.id] && visiblePins.length ? visiblePins[pinBannerIdx % visiblePins.length] : null)
  const recallBanner = $derived(
    workspace.recalledDraft && channel && workspace.recalledDraft.channelId === channel.id && Date.now() - workspace.recalledDraft.at < 120_000
      ? workspace.recalledDraft : null,
  )
  const selectedMember = $derived(workspace.allMembers.find(member => member.id === memberId))
  const dmCandidates = $derived(workspace.members.filter(member => {
    if (member.id === workspace.user?.id) return false
    const query = dmSearch.trim().replace(/^@/, '').toLowerCase()
    return member.username.includes(query) || member.display_name.toLowerCase().includes(query)
  }))

  const rightPanel = $derived(panels.find(panel => panel.id === workspace.rightMode) ?? panels[0])
  const panelItems = $derived(panels.filter(panel => workspace.canOpenRightPanel(panel.id)).map(panelItem))
  const notifyOption = $derived(notifyOptions.find(item => item.id === (channel?.notify_level ?? (channel?.muted ? 'mute' : 'all'))) ?? notifyOptions[0])
  const moreItems = $derived.by((): MenuItem[] => {
    if (!channel) return []
    const { id, starred } = channel
    const items = panels.filter(item => item.id === 'memory' || item.id === 'artifacts' || item.id === 'files')
      .map(panelItem)
    items.push({
      id: 'star',
      label: starred ? '取消星标频道' : '星标频道',
      icon: Star,
      onSelect: () => void workspace.toggleStar(id).catch(error => workspace.report(error)),
    })
    items.push({ id: 'notification', label: `通知：${notifyOption.label}`, icon: notifyOption.icon, onSelect: () => openModal('notifications') })
    if (channel.type !== 'dm') items.push({ id: 'settings', label: '频道设置', icon: Settings2, onSelect: openChannelSettings })
    return items
  })

  $effect(() => {
    if (openRight && channel && !workspace.canOpenRightPanel(workspace.rightMode)) workspace.closeRightPanel()
  })

  $effect(() => {
    const back = mobileRightBack
    if (narrow && openRight && back && !back.closest('aside')?.contains(document.activeElement)) back.focus()
  })

  function panelItem(panel: typeof panels[number]): MenuItem {
    return {
      ...panel,
      active: openRight && workspace.rightMode === panel.id,
      onSelect: () => openPanel(panel.id),
    }
  }

  function openModal(next: Modal) {
    dmSearch = ''
    actionError = ''
    drawer = false
    modal = next
  }

  function switchChannel(direction: -1 | 1, unreadOnly: boolean) {
    const ids = [...new Set(Array.from(shell?.querySelectorAll<HTMLElement>('[data-nav-channel]') ?? [], row => row.dataset.navChannel ?? ''))]
    const active = ids.indexOf(workspace.activeId)
    const from = active < 0 ? (direction === 1 ? -1 : ids.length) : active
    const candidates = direction === 1 ? ids.slice(from + 1) : ids.slice(0, from).reverse()
    const byId = new Map(workspace.channels.map(room => [room.id, room]))
    const id = candidates.find(id => {
      const room = byId.get(id)
      return room && (!unreadOnly || (room.mention_count ?? 0) > 0 || (room.unread_count > 0 && !room.muted))
    })
    if (id) {
      workspace.select(id)
      drawer = false
    }
  }

  function closeEscapeLayer() {
    if (workspace.lightbox) { workspace.lightbox = null; return }
    if (workspace.quickSwitchOpen) { workspace.quickSwitchOpen = false; return }
    if (workspace.shortcutsOpen) { workspace.shortcutsOpen = false; return }
    if (workspace.settings.tab) { void workspace.settings.close(); return }
    if (workspace.searchOpen) { workspace.searchOpen = false; return }
    if (workspace.forwardIds) { workspace.forwardIds = null; return }
    if (workspace.pollModalOpen) { workspace.pollModalOpen = false; return }
    if (workspace.closeFloatingLayer()) return
    if (drawer) { drawer = false; void tick().then(() => drawerTrigger?.focus()); return }
    if (openRight) {
      if (channel && thread && workspace.replyingTo[scopeKey(channel.id, thread)]) lastThreadReply = { channelId: channel.id, threadId: thread }
      closeRight()
      return
    }
    if (channel) {
      if (lastThreadReply?.channelId === channel.id) {
        workspace.setReply(channel.id, lastThreadReply.threadId, null)
        lastThreadReply = undefined
      } else {
        workspace.setReply(channel.id, null, null)
      }
    }
  }

  function onWorkspaceKey(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing) return
    if (workspace.quickSwitchOpen && matchesShortcut(event, shortcuts.quickSwitch)) {
      event.preventDefault()
      workspace.quickSwitchOpen = false
      return
    }
    if (document.querySelector('dialog[open]') || workspace.lightbox && !matchesShortcut(event, shortcuts.escape)) return
    if (matchesShortcut(event, shortcuts.escape)) {
      event.preventDefault()
      closeEscapeLayer()
    } else if (matchesShortcut(event, shortcuts.quickSwitch)) {
      event.preventDefault()
      drawer = false
      workspace.quickSwitchOpen = !workspace.quickSwitchOpen
    } else if (matchesShortcut(event, shortcuts.help) && !isEditingTarget(event.target)) {
      event.preventDefault()
      workspace.shortcutsOpen = true
    } else if (matchesShortcut(event, shortcuts.previousUnread) || matchesShortcut(event, shortcuts.nextUnread)
      || matchesShortcut(event, shortcuts.previous) || matchesShortcut(event, shortcuts.next)) {
      event.preventDefault()
      switchChannel(event.key === shortcuts.previous.key ? -1 : 1, event.shiftKey)
    }
  }
  function openDevices(id = '') {
    drawer = false
    deviceCenter = id
  }
  function addRemoteProject(id: string) {
    newProjectHost = id
    openModal('new-folder')
  }
  function closeModal() { modal = null; newProjectHost = ''; previewFile = null; editingFolder = null; targetFolderId = ''; actionError = '' }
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

  function focusDraft() {
    if (narrow) workspace.closeRightPanel()
    void tick().then(() => composer?.startChat())
  }

  function openChannelSettings() {
    if (!channel) return
    void workspace.loadMembers(channel.id, true)
    openModal('channel-settings')
  }

  function closeRight() {
    const returnFocus = workspace.rightMode === 'pins' ? pinsToggle : membersToggle
    workspace.closeRightPanel()
    void tick().then(() => returnFocus?.focus())
  }

  function openPanel(mode: RightPanelMode) {
    workspace.openRightPanel(mode)
  }

  function toggleRightMode(mode: RightPanelMode) {
    if (workspace.rightMode === mode && openRight) closeRight()
    else openPanel(mode)
  }

  async function launchDm(id: string) {
    actionBusy = true
    actionError = ''
    try { await workspace.dm(id); closeModal() }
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
    } catch (failure) { actionError = errorText(failure) }
    finally { actionBusy = false }
  }

  async function chooseNotify(level: NotifyLevel) {
    if (!channel) return
    actionBusy = true
    actionError = ''
    try {
      await workspace.setNotifyLevel(channel.id, level)
      closeModal()
    } catch (error) {
      actionError = errorText(error)
    } finally {
      actionBusy = false
    }
  }

  function restoreRecalled() {
    if (!recallBanner) return
    const key = recallBanner.threadId ? `${recallBanner.channelId}/${recallBanner.threadId}` : recallBanner.channelId
    workspace.drafts.set(key, { text: recallBanner.text, attachments: [] })
    workspace.recalledDraft = null
  }
</script>

<div class="discord-shell" class:compact={sidebarHidden} bind:this={shell} class:right-hidden={!workspace.rightOpen} class:has-thread={showingSpecialRight} class:has-workbench={showingWorkbench}
  class:wide-workbench={wideWorkbench}>
  <Sidebar {workspace} {openDevices} open={drawer} blocked={narrow && openRight} close={() => { drawer = false }}
    openNewFolder={() => openModal('new-folder')}
    {openEditFolder}
    {openNewChannel}
    openDmPicker={() => openModal('dm')}
    openGroupDmPicker={() => { groupDmIds = []; groupDmName = ''; openModal('group-dm') }} />

  {#if drawer}
    <button class="drawer-shade left-shade" type="button" aria-label="收起侧栏" title="收起侧栏" onclick={() => { drawer = false }}></button>
  {/if}

  <main class="chat-main" inert={narrow && (openRight || drawer)}>
    <header class="chat-header">
      <button class="icon-button sidebar-toggle" type="button" aria-label={sidebarHidden ? '展开侧栏' : '折叠侧栏'}
        aria-expanded={!sidebarHidden} title={sidebarHidden ? '展开侧栏' : '折叠侧栏'} onclick={() => {
          compact = !sidebarHidden
          if (wideWorkbench) workspace.workbench.wide = false
        }}>
        <PanelLeft size={18} />
      </button>
      <button bind:this={drawerTrigger} class="icon-button mobile-only" type="button" aria-label="打开频道列表" aria-expanded={drawer}
        title="打开频道列表" onclick={() => { drawer = true; void tick().then(() => shell?.querySelector<HTMLButtonElement>('.quick-jump')?.focus()) }}>
        <MenuIcon size={20} />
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
            <button type="button" class="channel-switch" aria-label={'切换频道，当前为 ' + channelTitle}
              title="切换频道" onclick={() => { workspace.quickSwitchOpen = true }}>
              <span>{channelTitle}</span><ChevronDown size={14} />
            </button>
            {#if peer?.kind === 'bot'}<span class="bot-tag">BOT</span>{/if}
          </h1>
          {#if channel.topic}
            <p title={channel.topic}>{channel.topic}</p>
          {:else if peer}
            <p>@{peer.username}{peer.status_text ? ` · ${peer.status_text}` : ''}</p>
          {/if}
        </div>

        <div class="header-actions">
          {#if channel.type === 'board'}
            <button type="button" class="icon-button" class:active-icon={boardCardMode}
              title={boardCardMode ? '切换为聊天流' : '切换为卡片墙'}
              aria-label={boardCardMode ? '切换为聊天流' : '切换为卡片墙'}
              onclick={() => { boardCardMode = !boardCardMode }}>
              {#if boardCardMode}<List size={17} />{:else}<LayoutGrid size={17} />{/if}
            </button>
          {/if}

          <button type="button" class="icon-button" title="搜索频道消息" aria-label="搜索此频道消息"
            onclick={() => workspace.openSearch(channel.id)}>
            <Search size={16} />
          </button>

          <button type="button" class="icon-button badge-button" bind:this={pinsToggle} class:active-icon={openRight && workspace.rightMode === 'pins'}
            title="置顶消息" aria-label="置顶消息" aria-expanded={openRight && workspace.rightMode === 'pins'} onclick={() => toggleRightMode('pins')}>
            <Pin size={16} />
            {#if channel.pinned_count > 0}<span>{channel.pinned_count}</span>{/if}
          </button>

          <button type="button" class="icon-button" bind:this={membersToggle} class:active-icon={openRight && workspace.rightMode === 'members'}
            title="频道成员" aria-label="频道成员" aria-expanded={openRight && workspace.rightMode === 'members'} onclick={() => toggleRightMode('members')}>
            <UsersRound size={17} />
          </button>

          <Menu items={moreItems} label="更多频道操作">
            {#snippet trigger(props)}
              <button type="button" {...props} class="icon-button" title="更多频道操作" aria-label="更多频道操作"
                class:active-icon={moreItems.some(item => item.active)}>
                <MoreHorizontal size={17} />
              </button>
            {/snippet}
          </Menu>

        </div>
      {:else}
        <div class="channel-title"><h1>ChiorIM</h1></div>
      {/if}
    </header>

    <ConnectionBanner {workspace} />
    {#if channel?.effective_work_dir}
      <ProjectBar {workspace} {openDevices} path={channel.effective_work_dir} toggle={toggleRightMode} {openRight} />
    {/if}

    {#if currentPinBanner && channel}
      <div class="pinned-banner">
        <Pin size={13} />
        <button type="button" class="pinned-banner-text"
          onclick={() => void workspace.jumpToMessage(channel.id, currentPinBanner.id, currentPinBanner.thread_root_id)}>
          <strong>{currentPinBanner.webhook_name ?? currentPinBanner.author.display_name}：</strong>
          <span>{currentPinBanner.content.replace(/\s+/g, ' ').slice(0, 120) || '[附件消息]'}</span>
        </button>
        {#if visiblePins.length > 1}
          <button type="button" class="choice-quick" onclick={() => { pinBannerIdx = (pinBannerIdx + 1) % visiblePins.length }}>
            {(pinBannerIdx % visiblePins.length) + 1}/{visiblePins.length}
          </button>
        {/if}
        <button type="button" class="icon-button" title="收起置顶条" aria-label="收起置顶条" onclick={() => { pinBannerDismissed = { ...pinBannerDismissed, [channel.id]: true } }}>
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
        <button type="button" class="icon-button" onclick={() => { workspace.recalledDraft = null }} title="关闭撤回提示" aria-label="关闭撤回提示"><X size={13} /></button>
      </div>
    {/if}

    {#if channel}
      {#key channel.id}
        {#if channel.type === 'board' && boardCardMode}
          <BoardView {workspace} {channel} {preview} />
        {:else}
          <MessageFeed {workspace} {channel} {preview} startChat={(username) => void composer?.startChat(username)}
            addProject={() => openModal('new-folder')} />
        {/if}
        <Composer bind:this={composer} {workspace} channel={channel.id}
          placeholder={channel.type === 'board' ? '写一条留言…' : channel.type === 'dm' ? `消息 @${peer?.username ?? ''}` : `发送消息到 #${channelTitle}`}
          {preview} />
      {/key}
    {:else}
      <div class="workspace-empty">
        <EmptyState icon={MessageSquare} title="选择一个频道开始" description="从左侧选择频道，或新建一个">
          {#snippet actions()}
            <button class="button primary" type="button" onclick={() => openNewChannel()}><Plus size={15} /> 新建频道</button>
          {/snippet}
        </EmptyState>
      </div>
    {/if}
  </main>

  {#if channel && openRight}
    <aside class="right-panel" class:desktop-visible={workspace.rightOpen} class:mobile-visible={workspace.rightMobileOpen} aria-label={rightPanel.label}>
      {#if !narrow && showingWorkbench && shell && workspace.user}
        {#key workspace.user.id + ':' + wideWorkbench}
          <WorkbenchResize {shell} account={workspace.user.id} wide={wideWorkbench} />
        {/key}
      {/if}
      <header class="panel-header">
        <div>
          <button bind:this={mobileRightBack} class="icon-button right-panel-back" type="button" aria-label="返回频道" title="返回频道" onclick={closeRight}>
            <ArrowLeft size={18} />
          </button>
          <rightPanel.icon size={15} />
          <h2>{rightPanel.label}</h2>
          {#if workspace.rightMode === 'members'}<span class="panel-count">{channel.member_count}</span>{/if}
        </div>
        <div>
          {#if sourcePanel}
            {@const code = workspace.rightMode === 'code'}
            <button class="icon-button" type="button" title={code ? '查看 Git 改动' : '查看代码'} aria-label={code ? '查看 Git 改动' : '查看代码'}
              onclick={() => openPanel(code ? 'git' : 'code')}>
              {#if code}<GitBranch size={15} />{:else}<Code2 size={15} />{/if}
            </button>
            {#if !narrow}
              {@const wide = workspace.workbench.wide}
              <button type="button" class="icon-button" title={wide ? '恢复工作台宽度' : '加宽工作台'} aria-label={wide ? '恢复工作台宽度' : '加宽工作台'}
                onclick={() => { workspace.workbench.wide = !wide }}>
                {#if wide}<Minimize2 size={15} />{:else}<Maximize2 size={15} />{/if}
              </button>
            {/if}
          {/if}
          <Menu items={panelItems} label="切换右栏面板">
            {#snippet trigger(props)}
              <button type="button" {...props} class="icon-button" aria-label="切换右栏面板" title="切换右栏面板">
                <ChevronDown size={16} />
              </button>
            {/snippet}
          </Menu>
          <button class="icon-button right-panel-close" type="button" aria-label="关闭右栏" title="关闭右栏" onclick={closeRight}><X size={16} /></button>
        </div>
      </header>

      {#if workspace.rightMode === 'thread' && thread}
        {#key thread}
          <MessageFeed {workspace} {channel} {thread} {preview} />
          <Composer {workspace} channel={channel.id} {thread} placeholder="回复 Thread…" {preview} />
        {/key}
      {:else if workspace.rightMode === 'members'}
        <MemberList members={workspace.roomMembers} open={openMember} />
      {:else}
        {#key workspace.workbenchKey}<RightDrawerContent {workspace} {channel} {canManage} {preview} onDraft={focusDraft} />{/key}
      {/if}
    </aside>
  {/if}
</div>

{#if deviceCenter !== null}
  {@const initialId = deviceCenter}
  <LazyOverlay title="远程设备" load={loadDeviceCenter} close={() => { deviceCenter = null }}>
    {#snippet children(View, close)}
      <View {workspace} {initialId} {close} addProject={addRemoteProject} editProject={openEditFolder} newChannel={openNewChannel} />
    {/snippet}
  </LazyOverlay>
{/if}

{#if workspace.settings.tab}
  <LazyOverlay title="设置中心" size="settings" load={loadSettingsCenter} close={() => void workspace.settings.close()}>
    {#snippet children(View)}<View {workspace} />{/snippet}
  </LazyOverlay>
{/if}

{#if workspace.searchOpen}
  <LazyOverlay title="搜索" size="search" load={loadSearchModal} close={() => { workspace.searchOpen = false }}>
    {#snippet children(View, close)}<View {workspace} {close} />{/snippet}
  </LazyOverlay>
{/if}

{#if workspace.quickSwitchOpen}
  <LazyOverlay title="快速切换" load={loadQuickSwitcher} close={() => { workspace.quickSwitchOpen = false }}>
    {#snippet children(View, close)}<View {workspace} {close} />{/snippet}
  </LazyOverlay>
{/if}

{#if workspace.shortcutsOpen}
  <LazyOverlay title="快捷键" load={loadShortcutsHelp} close={() => { workspace.shortcutsOpen = false }}>
    {#snippet children(View, close)}<View {close} />{/snippet}
  </LazyOverlay>
{/if}

{#if workspace.forwardIds?.length}
  {@const messageIds = workspace.forwardIds}
  <LazyOverlay title="转发面板" load={loadForwardModal} close={() => { workspace.forwardIds = null }}>
    {#snippet children(View, close)}<View {workspace} {messageIds} {close} />{/snippet}
  </LazyOverlay>
{/if}

{#if modal}
  {#key modal}
    <Dialog
      title={modal === 'attachment' ? (previewFile?.name ?? '图片预览')
        : modal === 'new-folder' ? '添加项目'
        : modal === 'edit-folder' ? `文件夹设置 · ${editingFolder?.name ?? ''}`
        : modal === 'new-channel' ? '新建频道'
        : modal === 'channel-settings' ? `频道设置 · #${channel?.name ?? ''}`
        : modal === 'notifications' ? '频道通知'
        : modal === 'group-dm' ? '快速发起多人群聊'
        : modal === 'dm' ? '发起私聊' : '成员资料'}
      close={closeModal}
      wide={['channel-settings', 'attachment', 'new-folder', 'edit-folder'].includes(modal)}>
      {#if modal === 'new-folder'}
        <WorkspaceEditor {workspace} deviceId={newProjectHost} close={closeModal} />
      {:else if modal === 'edit-folder' && editingFolder}
        <WorkspaceEditor {workspace} initial={editingFolder} close={closeModal} />
      {:else if modal === 'new-channel'}
        <Channels {workspace} defaultWorkspaceId={targetFolderId} close={closeModal} />
      {:else if modal === 'channel-settings' && channel}
        <Channels {workspace} room={channel} close={closeModal} />
      {:else if modal === 'notifications'}
        <div class="drawer-tabs" role="group" aria-label="通知级别">
          {#each notifyOptions as option (option.id)}
            <button type="button" class:active={notifyOption.id === option.id} aria-pressed={notifyOption.id === option.id}
              disabled={actionBusy} onclick={() => void chooseNotify(option.id)}>{option.label}</button>
          {/each}
        </div>
        {#if actionError}<p class="form-error" role="alert">{actionError}</p>{/if}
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
  {@const { images, index } = workspace.lightbox}
  <LazyOverlay title="图片预览" load={loadImageLightbox} close={() => { workspace.lightbox = null }}>
    {#snippet children(View, close)}<View {images} {index} onClose={close} />{/snippet}
  </LazyOverlay>
{/if}

<UserPopover {workspace} />

{#if workspace.pollModalOpen && channel}
  <LazyOverlay title="投票面板" load={loadPollModal} close={() => { workspace.pollModalOpen = false }}>
    {#snippet children(View, close)}<View {workspace} channelId={channel.id} threadRootId={workspace.threadId} {close} />{/snippet}
  </LazyOverlay>
{/if}
