import { replaceState } from '$app/navigation'
import { page } from '$app/state'
import { SvelteSet } from 'svelte/reactivity'
import { DraftStore, scopeKey } from './drafts.svelte'
import { SettingsNavigation } from './settings-navigation.svelte'
import { WorkspaceConnection } from './workspace-connection.svelte'
import { WorkbenchSession } from './workbench-session.svelte'
import { MessageCache } from './message-cache.svelte'
import { MessageOutbox } from './message-outbox.svelte'
import {
  authResponseSchema, channelListSchema, channelPreferenceSchema, channelSchema,
  dmCreateSchema, memberListSchema, messagePatchSchema, messageSchema,
  okResponseSchema, userSchema, workspaceListSchema,
} from '@chiorim/shared'
import type {
  Attachment, BoardPriority, BoardStage, BoardStatus, Bookmark, BridgeRuntime, Channel, ChannelFile, ChannelPermission,
  ClientDown, InboxItem, Member, Message, NotifyLevel, ReadReceipt, RegisterRequest, Role,
  SendMessageRequest, Skill, Sticker, User, Workspace as FolderWorkspace,
} from '@chiorim/shared'
import {
  addPin, api, ApiFailure, createGroupDm, errorText, forkMessage, getSession, listBookmarks, listChannelFiles,
  listChannelReads, listInbox, listPins, listRoles, listSkills, markAllInboxRead, markInboxRead,
  regenerateMessage, removeBookmark, removeMessage, removePin, runSlashCommand, saveBookmark,
  toggleReaction, updateChannelPrefs,
} from '$lib/api'

export { scopeKey }

const RIGHT_PANEL_MODES = ['members', 'pins', 'files', 'bookmarks', 'code', 'git', 'terminal', 'memory', 'artifacts', 'inbox'] as const
export type RightPanelMode = typeof RIGHT_PANEL_MODES[number] | 'thread'

export type Toast = {
  id: number
  kind: 'info' | 'success' | 'error'
  text: string
  action?: { label: string; run: () => void }
}

type DeferredDelete = {
  message: Message
  recallableText: string | null
  timer: ReturnType<typeof setTimeout>
  toastId: number
  request?: Promise<void>
}

export type ConfirmRequest = {
  title: string
  description: string
  confirmLabel?: string
  danger?: boolean
  resolve: (ok: boolean) => void
}

type Presence = { online: boolean; runtime?: BridgeRuntime }
const errorOf = (event: Extract<ClientDown, { type: 'error' }>) => event.error.message

export class Workspace {
  phase = $state<'loading' | 'auth' | 'workspace' | 'error'>('loading')
  failure = $state('')
  initialized = $state(false)
  user = $state<User | null>(null)
  workspaces = $state<FolderWorkspace[]>([])
  channels = $state<Channel[]>([])
  directory = $state<Record<string, Member>>({})
  presence = $state<Record<string, Presence>>({})
  memberIds = $state<Record<string, string[]>>({})
  activeId = $state('')
  threadId = $state<string | null>(null)
  rightMode = $state<RightPanelMode>('members')
  rightOpen = $state(false)
  rightMobileOpen = $state(false)
  private transport = new WorkspaceConnection({
    receive: event => this.receive(event),
    disconnected: () => { this.readSent.clear(); this.outbox.disconnected() },
    sessionEnded: () => { this.reset(); this.phase = 'auth' },
    report: error => this.report(error),
  })
  get connection() { return this.transport.status }
  readonly outbox = new MessageOutbox(event => this.transport.send(event))
  readonly drafts = new DraftStore()
  readonly settings = new SettingsNavigation(() => Boolean(this.user?.is_admin), options => this.confirm(options))

  theme = $state<'dark' | 'light'>('dark')
  chatLayout = $state<'stream' | 'bubble'>('stream')
  enterSends = $state(true)
  desktopNotify = $state(false)
  soundNotify = $state(false)
  readonly messages = new MessageCache({
    signal: () => this.lifetime.signal,
    retainedDetails: () => [this.threadId, this.active?.pinned_message_id],
    missing: id => { if (this.threadId === id) this.closeThread() },
    report: error => this.report(error),
  })
  pendingDeleteIds = new SvelteSet<string>()
  typing = $state<Record<string, string[]>>({})
  replyingTo = $state<Record<string, Message | null>>({})
  highlightedId = $state<string | null>(null)
  unreadStartId = $state<Record<string, string | null>>({})
  popoverUser = $state<{ userId: string; x: number; y: number } | null>(null)
  lightbox = $state<{ images: Attachment[]; index: number } | null>(null)
  codeJumpTarget = $state<{ relPath: string; startLine?: number; endLine?: number } | null>(null)
  pollModalOpen = $state(false)

  // Side drawer caches & Phase A IM state
  pins = $state<Message[]>([])
  pinsLoading = $state(false)
  files = $state<ChannelFile[]>([])
  filesLoading = $state(false)
  bookmarks = $state<Bookmark[]>([])
  bookmarksLoading = $state(false)
  bookmarkIds = $derived(new Set(this.bookmarks.map(item => item.message.id)))
  activeArtifactId = $state<string | null>(null)
  skills = $state<Skill[]>([])
  roles = $state<Role[]>([])
  inbox = $state<InboxItem[]>([])
  inboxLoading = $state(false)
  private inboxRequest = 0
  private bookmarksRequest = 0
  unreadInboxCount = $derived(this.inbox.filter(i => !i.read_at).length)
  reads = $state<Record<string, ReadReceipt[]>>({})
  channelActivity = $state<Record<string, Array<{ bot_id: string; bot_name: string; triggered_by: string; queued: number }>>>({})
  selecting = $state(false)
  selectedIds = $state<string[]>([])
  forwardIds = $state<string[] | null>(null)
  recalledDraft = $state<{ channelId: string; threadId: string | null; text: string; at: number } | null>(null)

  // Global overlays
  searchOpen = $state(false)
  searchChannelFilter = $state('')
  searchInitialQuery = $state('')
  quickSwitchOpen = $state(false)
  shortcutsOpen = $state(false)
  recentChannelIds = $state<string[]>([])
  confirmState = $state<ConfirmRequest | null>(null)
  toasts = $state<Toast[]>([])

  // Derived selectors
  active = $derived(this.channels.find(channel => channel.id === this.activeId))
  activeFolder = $derived(this.workspaces.find(folder => folder.id === this.active?.workspace_id))
  workbenchKey = $derived(JSON.stringify([this.user?.id, this.activeId, this.activeFolder?.host_bot_id, this.active?.effective_work_dir]))
  workbench = $derived.by(() => {
    void this.workbenchKey
    return new WorkbenchSession()
  })
  remoteHost = $derived(this.projectDevice(this.activeFolder))

  projectDevice(folder?: FolderWorkspace) {
    const id = folder?.host_bot_id
    if (!id || this.directory[id]?.bot?.mode === 'local') return null
    const bot = this.directory[id]
    const live = this.presence[id]
    return {
      id, name: live?.runtime?.hostname ?? folder.host_name ?? bot?.display_name ?? '远程设备',
      online: this.connection === 'connected' && Boolean(live?.online ?? bot?.online) && !bot?.disabled,
    }
  }

  totalUnread = $derived(this.channels.reduce((sum, channel) => sum + (channel.muted ? 0 : channel.unread_count), 0))
  members = $derived(
    Object.values(this.directory)
      .filter(member => !member.disabled)
      .map(member => this.withPresence(member))
      .sort((a, b) => a.username.localeCompare(b.username)),
  )
  canBindDevice(id?: string | null) {
    if (this.user?.is_admin) return true
    const bot = id ? this.directory[id]?.bot : undefined
    return Boolean(this.user && bot?.mode === 'bridge' && bot.owner_id === this.user.id)
  }

  remoteDevices = $derived(this.members.flatMap(member => {
    if (member.bot?.mode !== 'bridge') return []
    const runtime = member.bot.runtime_meta
    return [{
      bot_id: member.id, canBind: this.canBindDevice(member.id), username: member.username, display_name: member.display_name,
      hostname: runtime?.hostname ?? this.workspaces.find(folder => folder.host_bot_id === member.id)?.host_name,
      driver: runtime?.driver ?? member.bot.driver_hint, runtime,
      online: this.connection === 'connected' && member.online,
    }]
  }))
  allMembers = $derived(
    Object.values(this.directory)
      .map(member => this.withPresence(member))
      .sort((a, b) => a.username.localeCompare(b.username)),
  )
  roomMembers = $derived((this.memberIds[this.activeId] ?? []).flatMap(id => {
    const member = this.directory[id]
    return member && !member.disabled ? [this.withPresence(member)] : []
  }))

  roomAgents = $derived(this.roomMembers.filter(member => member.kind === 'bot'))

  private lifetime = new AbortController()
  private highlightTimer?: ReturnType<typeof setTimeout>
  private readTimer?: ReturnType<typeof setTimeout>
  private readQueue = new Map<string, string>()
  private readSent = new Map<string, string>()
  private typingAt = new Map<string, number>()
  private typingTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private deferredDeletes = new Map<string, DeferredDelete>()
  private channelEdits = new Map<string, Channel | null>()
  private directoryEdits = new Map<string, Member | null>()
  private syncingLists?: Promise<void>
  private listsGeneration?: AbortSignal
  private memberLoads = new Map<string, { again: boolean }>()
  private toastSeq = 0
  private pinsRequest = 0
  private filesRequest = 0
  private floatingLayers: Array<() => void> = []

  /** persist=false 用于"跟随系统"解析结果：仅生效，不写回用户选择。 */
  setTheme(theme: 'dark' | 'light', persist = true) {
    if (persist) {
      try { localStorage.setItem('chior-theme', theme) } catch { return false }
    }
    this.theme = theme
    document.documentElement.dataset.theme = theme
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    if (meta) meta.content = theme === 'dark' ? '#0b1110' : '#e4ece9'
    return true
  }

  setNotifyPrefs(desktop: boolean, sound: boolean) {
    if (desktop !== this.desktopNotify) localStorage.setItem('chior-notify-desktop', desktop ? '1' : '0')
    if (sound !== this.soundNotify) localStorage.setItem('chior-notify-sound', sound ? '1' : '0')
    this.desktopNotify = desktop
    this.soundNotify = sound
  }

  toast(text: string, kind: Toast['kind'] = 'info', action?: Toast['action'], duration = 4200) {
    const id = ++this.toastSeq
    const retained = this.toasts.filter(item => !item.action).slice(-3)
    this.toasts = [...this.toasts.filter(item => item.action || retained.includes(item)), { id, kind, text, action }]
    setTimeout(() => { this.dismissToast(id) }, duration)
    return id
  }

  dismissToast(id: number) {
    this.toasts = this.toasts.filter(item => item.id !== id)
  }

  deferDelete(message: Message, recallableText: string | null) {
    if (this.deferredDeletes.has(message.id)) return
    this.pendingDeleteIds.add(message.id)
    const toastId = this.toast('已删除', 'info', {
      label: '撤销',
      run: () => {
        const deletion = this.deferredDeletes.get(message.id)
        if (!deletion || deletion.request) return
        clearTimeout(deletion.timer)
        this.dismissToast(deletion.toastId)
        this.deferredDeletes.delete(message.id)
        this.pendingDeleteIds.delete(message.id)
      },
    }, 5000)
    const timer = setTimeout(() => { void this.commitDeferredDelete(message.id) }, 5000)
    this.deferredDeletes.set(message.id, { message, recallableText, timer, toastId })
  }

  private commitDeferredDelete(id: string) {
    const deletion = this.deferredDeletes.get(id)
    if (!deletion) return
    if (deletion.request) return deletion.request
    clearTimeout(deletion.timer)
    this.dismissToast(deletion.toastId)
    if (this.messages.findMessage(id)?.reply_count) {
      this.deferredDeletes.delete(id)
      this.pendingDeleteIds.delete(id)
      this.toast('这条消息已有回复，已取消删除', 'info')
      return
    }
    deletion.request = this.deleteMessage(deletion.message, deletion.recallableText, true)
      .catch(error => this.report(error))
      .finally(() => {
        if (this.deferredDeletes.get(id) !== deletion) return
        this.deferredDeletes.delete(id)
        this.pendingDeleteIds.delete(id)
      })
    return deletion.request
  }

  async flushDeferredDeletes() {
    await Promise.all(Array.from(this.deferredDeletes.keys(), id => this.commitDeferredDelete(id)))
  }

  async deleteMessage(message: Message, recallableText: string | null, keepalive = false) {
    const signal = this.lifetime.signal
    try {
      await removeMessage(message.id, keepalive)
    } catch (error) {
      if (!(error instanceof ApiFailure && error.status === 404)) throw error
    }
    if (signal.aborted) return
    this.removeMessageFromView(message.channel_id, message.id)
    if (recallableText) {
      this.recalledDraft = {
        channelId: message.channel_id,
        threadId: message.thread_root_id,
        text: recallableText,
        at: Date.now(),
      }
    }
    if (message.thread_root_id && this.connection !== 'connected') {
      await this.messages.loadDetail(message.thread_root_id, true)
    }
  }

  confirm(options: Omit<ConfirmRequest, 'resolve'>): Promise<boolean> {
    if (this.confirmState) this.confirmState.resolve(false)
    return new Promise<boolean>(resolve => {
      this.confirmState = { ...options, resolve }
    })
  }

  answerConfirm(ok: boolean) {
    const current = this.confirmState
    this.confirmState = null
    current?.resolve(ok)
  }

  openSearch(channelId = '', query = '') {
    this.searchChannelFilter = channelId
    this.searchInitialQuery = query
    this.searchOpen = true
  }

  registerFloatingLayer(close: () => void) {
    this.floatingLayers.push(close)
    return () => {
      this.floatingLayers = this.floatingLayers.filter(item => item !== close)
    }
  }

  closeFloatingLayer() {
    const close = this.floatingLayers.at(-1)
    close?.()
    return Boolean(close)
  }

  async start() {
    try {
      // 与 app.html 的首帧预置保持一致：已保存的选择优先，未保存时跟随系统且不写回。
      const saved = localStorage.getItem('chior-theme')
      if (saved === 'light' || saved === 'dark') this.setTheme(saved, false)
      else this.setTheme(window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark', false)
      this.desktopNotify = localStorage.getItem('chior-notify-desktop') === '1' && typeof Notification !== 'undefined' && Notification.permission === 'granted'
      this.soundNotify = localStorage.getItem('chior-notify-sound') === '1'
      this.enterSends = localStorage.getItem('chior-enter-send') !== '0'
    } catch { this.setTheme('dark', false) }
    await this.bootstrap()
  }

  async bootstrap() {
    const signal = this.lifetime.signal
    this.phase = 'loading'
    try {
      const session = await getSession(signal)
      if (signal.aborted) return
      this.initialized = session.initialized
      if (session.user) {
        this.enter(session.user)
      } else {
        this.phase = 'auth'
      }
    } catch (error) {
      if (signal.aborted) return
      this.failure = errorText(error)
      this.phase = 'error'
    }
  }

  async authenticate(mode: 'login' | 'register', input: RegisterRequest) {
    const { user } = await api('/auth/' + mode, authResponseSchema, 'POST', input, this.lifetime.signal)
    this.enter(user)
  }

  private enter(user: User) {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem('chior-recent-channels:' + user.id) ?? '[]')
      this.recentChannelIds = Array.isArray(saved) ? [...new Set(saved.filter((id): id is string => typeof id === 'string'))].slice(0, 20) : []
    } catch { this.recentChannelIds = [] }
    this.user = user
    this.phase = 'workspace'
    this.initialized = true
    this.transport.start(user.id, this.lifetime.signal)
    void this.syncLists().then(() => {
      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search)
        const ch = params.get('channel')
        const msg = params.get('message')
        const thread = params.get('thread')
        const targetCh = ch ? this.channels.find(c => c.id === ch) : undefined
        if (targetCh) {
          if (msg) void this.jumpToMessage(targetCh.id, msg, thread)
          else this.select(targetCh.id)
          const url = new URL(window.location.href)
          url.searchParams.delete('channel')
          url.searchParams.delete('message')
          url.searchParams.delete('thread')
          replaceState(url, page.state)
        }
      }
    }).catch(error => this.report(error))
    void this.refreshBookmarks()
    void this.refreshSkills()
    void this.refreshInbox()
    void this.refreshRoles()
    this.drafts.load(user.id)
    if (typeof localStorage !== 'undefined') {
      const savedLayout = localStorage.getItem('chiorim_layout')
      if (savedLayout === 'bubble' || savedLayout === 'stream') this.chatLayout = savedLayout
    }
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      void navigator.serviceWorker.register('/sw.js').catch(() => {})
    }
  }

  setChatLayout(mode: 'stream' | 'bubble') {
    try { localStorage.setItem('chiorim_layout', mode) } catch { return false }
    this.chatLayout = mode
    return true
  }

  setEnterSends(enabled: boolean) {
    try { localStorage.setItem('chior-enter-send', enabled ? '1' : '0') } catch { return false }
    this.enterSends = enabled
    return true
  }

  hasPerm(perm: ChannelPermission, channel = this.active): boolean {
    if (!channel || !this.user) return false
    if (this.user.is_admin) {
      if (channel.archived_at && ['send_messages', 'attach_files', 'add_reactions', 'trigger_bots'].includes(perm)) return false
      return true
    }
    if (!channel.my_permissions?.length) return ['view_channel', 'send_messages', 'attach_files', 'add_reactions', 'trigger_bots', 'use_workbench'].includes(perm)
    return channel.my_permissions.includes(perm)
  }

  memberRoleColor(userId: string): string | null {
    const member = this.directory[userId]
    const colored = member?.roles?.find(r => Boolean(r.color))
    return colored?.color ?? null
  }

  async refreshSkills() {
    try { this.skills = await listSkills() } catch { /* optional */ }
  }

  async refreshRoles() {
    try { this.roles = await listRoles() } catch { /* optional */ }
  }

  async refreshInbox() {
    const request = ++this.inboxRequest
    this.inboxLoading = true
    try {
      const rows = await listInbox()
      if (request === this.inboxRequest) this.inbox = rows
    }
    catch { /* optional */ }
    finally { if (request === this.inboxRequest) this.inboxLoading = false }
  }

  async markInboxItemRead(id: string) {
    const updated = await markInboxRead(id)
    this.inbox = this.inbox.map(item => item.id === id ? updated : item)
  }

  async markAllInboxItemsRead() {
    await markAllInboxRead()
    const now = Date.now()
    this.inbox = this.inbox.map(item => item.read_at ? item : { ...item, read_at: now })
    this.channels = this.channels.map(c => c.mention_count ? { ...c, mention_count: 0 } : c)
  }

  async loadReads(channelId: string) {
    try { this.reads[channelId] = await listChannelReads(channelId) } catch { /* optional */ }
  }

  toggleSelectMode(initialId?: string) {
    if (this.selecting && !initialId) {
      this.selecting = false
      this.selectedIds = []
      return
    }
    this.selecting = true
    if (initialId) {
      this.selectedIds = this.selectedIds.includes(initialId) ? this.selectedIds : [...this.selectedIds, initialId]
    }
  }

  toggleSelectMessage(id: string) {
    this.selectedIds = this.selectedIds.includes(id)
      ? this.selectedIds.filter(x => x !== id)
      : [...this.selectedIds, id]
  }

  openForward(ids: string[]) {
    if (!ids.length) return
    this.forwardIds = ids
  }

  async toggleStar(channelId: string) {
    const ch = this.channels.find(c => c.id === channelId)
    if (!ch) return
    const updated = await updateChannelPrefs(channelId, { starred: !ch.starred })
    this.applyChannel(updated)
    this.toast(updated.starred ? '已星标置顶频道' : '已取消星标', 'info')
  }

  async setNotifyLevel(channelId: string, level: NotifyLevel) {
    const updated = await updateChannelPrefs(channelId, { notify_level: level })
    this.applyChannel(updated)
    const label = level === 'all' ? '全部消息提醒' : level === 'mentions' ? '仅 @提及提醒' : '彻底静音'
    this.toast(`频道通知已设为「${label}」`, 'info')
  }

  async startGroupDm(memberIds: string[], name?: string) {
    const channel = await createGroupDm(memberIds, name)
    this.applyChannel(channel)
    this.select(channel.id)
    return channel
  }

  async logout() {
    await this.flushDeferredDeletes()
    await api('/auth/logout', okResponseSchema, 'POST', undefined, this.lifetime.signal)
    this.reset()
    this.phase = 'auth'
  }

  private reset() {
    this.dispose()
    this.lifetime = new AbortController()
    this.workspaces = []
    this.channels = []
    this.directory = {}
    this.presence = {}
    this.memberIds = {}
    this.messages.reset()
    this.codeJumpTarget = null
    this.deferredDeletes.clear()
    this.pendingDeleteIds.clear()
    this.typing = {}
    this.replyingTo = {}
    this.unreadStartId = {}
    this.pins = []
    this.files = []
    this.bookmarks = []
    this.inbox = []
    this.inboxRequest++
    this.bookmarksRequest++
    this.inboxLoading = this.bookmarksLoading = false
    this.drafts.reset()
    this.readSent.clear()
    this.typingAt.clear()
    this.channelEdits.clear()
    this.directoryEdits.clear()
    this.memberLoads.clear()
    this.activeId = ''
    this.threadId = null
    this.rightMode = 'members'
    this.rightOpen = false
    this.rightMobileOpen = false
    this.settings.clear()
    this.searchOpen = false
    this.quickSwitchOpen = false
    this.shortcutsOpen = false
    this.recentChannelIds = []
    this.floatingLayers = []
    this.user = null
  }

  dispose() {
    void this.flushDeferredDeletes()
    this.lifetime.abort()
    this.outbox.reset()
    clearTimeout(this.highlightTimer)
    clearTimeout(this.readTimer)
    this.readTimer = undefined
    this.readQueue.clear()
    for (const timer of this.typingTimers.values()) clearTimeout(timer)
    this.typingTimers.clear()
    if (this.confirmState) { this.confirmState.resolve(false); this.confirmState = null }
  }

  report(error: unknown) {
    if (this.lifetime.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) return
    if (error instanceof ApiFailure && (error.status === 401 || error.code === 'ACCOUNT_DISABLED')) {
      this.reset()
      this.phase = 'auth'
      if (error.code === 'ACCOUNT_DISABLED') this.toast('账号已被停用。', 'error')
      return
    }
    this.toast(errorText(error), 'error')
  }

  private withPresence(member: Member): Member {
    const live = this.presence[member.id]
    if (!live) return member
    return {
      ...member,
      online: member.disabled ? false : live.online,
      bot: member.bot ? { ...member.bot, runtime_meta: live.runtime ?? null } : null,
    }
  }

  private maybeNotify(message: Message) {
    if (message.author_id === this.user?.id) return
    if (this.user?.dnd_until && this.user.dnd_until > Date.now()) return
    const room = this.channels.find(item => item.id === message.channel_id)
    if (!room || room.muted || room.notify_level === 'mute') return
    if (room.notify_level === 'mentions') {
      const me = this.user?.username?.toLowerCase()
      const hit = Boolean(me && (message.content.toLowerCase().includes(`@${me}`) || /@(?:all|here|everyone)\b/i.test(message.content)))
      if (!hit) return
    }
    const hidden = document.visibilityState !== 'visible'
    if (!hidden && message.channel_id === this.activeId) return
    if (this.soundNotify) this.playChime()
    if (this.desktopNotify && hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      const folder = room.workspace_id ? this.workspaces.find(ws => ws.id === room.workspace_id)?.name : ''
      const title = room.type === 'dm' ? message.author.display_name : `${message.author.display_name} · ${folder ? `${folder}/` : ''}#${room.name}`
      const body = message.content.trim().slice(0, 140) || '发来一条附件消息'
      const note = new Notification(title, { body, icon: '/icon.svg', tag: room.id })
      note.onclick = () => {
        window.focus()
        this.select(room.id)
        note.close()
      }
    }
  }

  private playChime() {
    try {
      const ctx = new AudioContext()
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(740, ctx.currentTime)
      osc.frequency.exponentialRampToValueAtTime(980, ctx.currentTime + 0.09)
      gain.gain.setValueAtTime(0.06, ctx.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.16)
      osc.connect(gain).connect(ctx.destination)
      osc.start()
      osc.stop(ctx.currentTime + 0.17)
      osc.onended = () => { void ctx.close() }
    } catch { /* Audio blocked */ }
  }

  private receive(event: ClientDown) {
    switch (event.type) {
      case 'ready': {
        this.user = event.user
        const ids = new Set(event.online_user_ids)
        this.presence = Object.fromEntries([...ids, ...Object.keys(this.directory)].map(id => [
          id, { online: ids.has(id), runtime: event.bridge_runtimes[id] },
        ]))
        const signal = this.lifetime.signal
        void this.syncLists().then(() => {
          if (signal.aborted || !this.activeId) return
          void this.loadMembers(this.activeId, true)
          void this.messages.loadFeed(this.activeId, null, 'sync')
          if (this.threadId) {
            void this.messages.loadDetail(this.threadId, true)
            void this.messages.loadFeed(this.activeId, this.threadId, 'sync')
          }
        }).catch(error => { if (!signal.aborted) this.report(error) })
        return
      }
      case 'presence.update':
        this.presence[event.user_id] = { online: event.online, runtime: event.runtime_meta }
        return
      case 'member.updated':
        this.directory[event.member.id] = event.member
        this.presence[event.member.id] = { online: event.member.online, runtime: event.member.bot?.runtime_meta ?? undefined }
        if (this.syncingLists) this.directoryEdits.set(event.member.id, event.member)
        if (event.member.id === this.user?.id) this.user = userSchema.parse(event.member)
        return
      case 'member.removed':
        delete this.directory[event.user_id]
        delete this.presence[event.user_id]
        if (this.syncingLists) this.directoryEdits.set(event.user_id, null)
        return
      case 'channel.updated': this.applyChannel(event.channel); return
      case 'workspace.updated': {
        const exists = this.workspaces.some(ws => ws.id === event.workspace.id)
        this.workspaces = exists
          ? this.workspaces.map(ws => ws.id === event.workspace.id ? event.workspace : ws)
          : [...this.workspaces, event.workspace]
        return
      }
      case 'workspace.removed': {
        this.workspaces = this.workspaces.filter(ws => ws.id !== event.workspace_id)
        return
      }
      case 'channel.removed':
        if (this.syncingLists) this.channelEdits.set(event.channel_id, null)
        this.channels = this.channels.filter(channel => channel.id !== event.channel_id)
        delete this.memberIds[event.channel_id]
        this.messages.dropChannel(event.channel_id)
        this.inbox = this.inbox.filter(item => item.channel_id !== event.channel_id)
        this.bookmarks = this.bookmarks.filter(item => item.message.channel_id !== event.channel_id)
        this.inboxRequest++
        this.bookmarksRequest++
        this.inboxLoading = this.bookmarksLoading = false
        if (event.channel_id === this.activeId) this.select(this.channels[0]?.id ?? '')
        return
      case 'message.created':
        if (event.client_nonce) this.outbox.dismiss(event.client_nonce)
        this.messages.applyMessage(event.message, true)
        this.maybeNotify(event.message)
        return
      case 'message.updated': this.messages.applyMessage(event.message); return
      case 'message.reactions': this.messages.reactions(event.message_id, event.reactions); return
      case 'message.deleted': this.removeMessageFromView(event.channel_id, event.message_id); return
      case 'message.delta': this.messages.delta(event); return
      case 'typing': this.receiveTyping(event); return
      case 'read.updated': {
        const list = this.reads[event.channel_id] ?? []
        const exists = list.some(r => r.user_id === event.user_id)
        const next = exists
          ? list.map(r => r.user_id === event.user_id ? { ...r, last_read_message_id: event.last_read_message_id, last_read_at: Date.now() } : r)
          : [...list, { user_id: event.user_id, last_read_message_id: event.last_read_message_id, last_read_at: Date.now() }]
        this.reads[event.channel_id] = next
        return
      }
      case 'inbox.created': {
        this.inbox = [event.item, ...this.inbox.filter(i => i.id !== event.item.id)].slice(0, 80)
        return
      }
      case 'roles.updated': {
        void this.refreshRoles()
        void this.syncLists()
        return
      }
      case 'channel.activity': {
        this.channelActivity[event.channel_id] = event.runs
        return
      }
      case 'error':
        if (event.client_nonce) this.outbox.fail(event.client_nonce, errorOf(event))
        else this.toast(errorOf(event), 'error')
    }
  }

  private applyChannel(channel: Channel) {
    if (this.syncingLists) this.channelEdits.set(channel.id, channel)
    const previous = this.channels.find(item => item.id === channel.id)
    this.channels = previous ? this.channels.map(item => item.id === channel.id ? channel : item) : [...this.channels, channel]
    if (channel.id !== this.activeId) return
    if (previous?.member_count !== channel.member_count) void this.loadMembers(channel.id, true)
    if (this.rightMode === 'pins' && previous?.pinned_count !== channel.pinned_count) void this.refreshPins(channel.id)
  }

  async syncLists() {
    const signal = this.lifetime.signal
    if (this.syncingLists && this.listsGeneration === signal) return this.syncingLists
    this.listsGeneration = signal
    const promise = Promise.all([
      api('/workspaces', workspaceListSchema, 'GET', undefined, signal),
      api('/channels', channelListSchema, 'GET', undefined, signal),
      api('/users', memberListSchema, 'GET', undefined, signal),
    ]).then(([workspaces, channels, members]) => {
      if (signal.aborted) return
      this.workspaces = workspaces
      const previous = this.active
      const byId = new Map(channels.map(channel => [channel.id, channel]))
      for (const [id, row] of this.channelEdits) row ? byId.set(id, row) : byId.delete(id)
      this.channels = [...byId.values()]
      const directory = Object.fromEntries(members.map(member => [member.id, member]))
      for (const [id, member] of this.directoryEdits) {
        if (member) directory[id] = member
        else delete directory[id]
      }
      this.directory = directory
      for (const member of Object.values(directory)) {
        if (!this.presence[member.id]) {
          this.presence[member.id] = { online: member.online, runtime: member.bot?.runtime_meta ?? undefined }
        }
      }
      const selected = byId.get(this.activeId)
      if (!selected) {
        // Restore only this tab's channel, after checking the current user's access.
        const firstChannel = this.initialChannel(byId)
          ?? this.channels.find(channel => channel.name === 'general' && channel.type === 'public')
          ?? this.channels.find(channel => channel.type !== 'dm')
          ?? this.channels[0]
        if (firstChannel) this.select(firstChannel.id)
      } else if (previous?.member_count !== selected.member_count) {
        void this.loadMembers(selected.id, true)
      }
    }).finally(() => {
      if (this.syncingLists !== promise) return
      this.syncingLists = undefined
      this.channelEdits.clear()
      this.directoryEdits.clear()
    })
    this.syncingLists = promise
    return promise
  }

  folderUnread(folderId: string) {
    return this.channels
      .filter(c => c.type !== 'dm' && c.workspace_id === folderId && !c.muted)
      .reduce((sum, c) => sum + c.unread_count, 0)
  }

  private pruneMemory() {
    const activeMain = this.activeId ? scopeKey(this.activeId, null) : ''
    const activeThread = this.activeId && this.threadId ? scopeKey(this.activeId, this.threadId) : ''
    const protectedKeys = new Set([activeMain, activeThread].filter(Boolean))
    for (const item of this.outbox.pending) protectedKeys.add(scopeKey(item.channel, item.payload.thread_root_id))

    this.messages.prune(protectedKeys)
  }

  private initialChannel(channels: Map<string, Channel>) {
    if (!this.user || this.activeId) return
    const explicit = new URLSearchParams(window.location.search).get('channel')
    if (explicit) return channels.get(explicit)
    try {
      const saved = sessionStorage.getItem('chior-active-channel:' + this.user.id)
      if (saved) return channels.get(saved)
    } catch { /* Storage may be disabled. */ }
  }

  private activateChannel(id: string) {
    if (id === this.activeId) return
    void this.flushDeferredDeletes()
    this.activeId = id
    this.threadId = null
    this.codeJumpTarget = null
    this.activeArtifactId = null
    this.pins = []
    this.files = []
    this.rightMode = 'members'
    this.rightOpen = false
    this.rightMobileOpen = false
    this.pinsLoading = false
    this.filesLoading = false
    if (!id) return
    this.recentChannelIds = [id, ...this.recentChannelIds.filter(item => item !== id)].slice(0, 20)
    if (this.user) {
      try { sessionStorage.setItem('chior-active-channel:' + this.user.id, id) } catch { /* optional */ }
      try { localStorage.setItem('chior-recent-channels:' + this.user.id, JSON.stringify(this.recentChannelIds)) } catch { /* optional */ }
    }
    let saved: string | null = null
    try { saved = localStorage.getItem(`chior-right-mode:${id}`) } catch { /* Optional */ }
    const restore = RIGHT_PANEL_MODES.find(mode => mode === saved)
    if (restore && window.matchMedia('(min-width: 901px)').matches) {
      this.openRightPanel(restore)
      this.rightMobileOpen = false
    }
    void this.loadMembers(id)
    void this.loadReads(id)
    if (!this.rightOpen || restore !== 'pins') void this.refreshPins(id)
  }

  select(id: string) {
    if (id === this.activeId) return
    this.activateChannel(id)
    if (!id) { this.pruneMemory(); return }
    const hadUnread = this.active?.unread_count ?? 0
    this.pruneMemory()
    void this.messages.loadFeed(id, null, 'sync').then(() => {
      if (hadUnread > 0) {
        const rows = this.messages.feed(id)?.rows ?? []
        const others = rows.filter(row => row.author_id !== this.user?.id)
        const firstUnread = others.at(-Math.min(hadUnread, others.length))
        this.unreadStartId[id] = firstUnread?.id ?? null
      } else {
        this.unreadStartId[id] = null
      }
    })
  }

  setChannel(channel: Channel) {
    this.applyChannel(channel)
  }

  async toggleMute(channelId: string) {
    const channel = this.channels.find(item => item.id === channelId)
    if (!channel) return
    const updated = await api(
      `/channels/${channelId}/preferences`, channelSchema, 'PATCH',
      channelPreferenceSchema.parse({ muted: !channel.muted }),
    )
    this.applyChannel(updated)
    this.toast(updated.muted ? '已静音该频道通知' : '已开启该频道通知', 'info')
  }

  async readAll() {
    await api('/channels/read-all', okResponseSchema, 'POST')
    this.unreadStartId = {}
    await this.syncLists()
    this.toast('已将全部频道标为已读', 'success')
  }

  async dm(id: string) {
    const channel = await api('/channels/dm', channelSchema, 'POST', dmCreateSchema.parse({ target_user_id: id }))
    this.applyChannel(channel)
    this.select(channel.id)
    return channel
  }

  openThread(id: string) {
    if (!this.activeId) return
    this.threadId = id
    this.openRightPanel('thread')
    this.pruneMemory()
    void this.messages.loadFeed(this.activeId, id, 'sync')
    if (!this.messages.findMessage(id)) void this.messages.loadDetail(id)
  }

  closeThread() {
    if (this.rightMode === 'thread') this.closeRightPanel()
    else this.threadId = null
  }

  canOpenRightPanel(mode: RightPanelMode) {
    const channel = this.active
    if (!channel) return false
    if (mode === 'thread') return Boolean(this.threadId)
    if (mode === 'code' || mode === 'git' || mode === 'terminal') {
      if (!channel.effective_work_dir || !this.hasPerm('use_workbench', channel)) return false
      if (mode === 'terminal') {
        const folder = this.workspaces.find(group => group.id === channel.workspace_id)
        return !folder?.host_bot_id && this.hasPerm('use_terminal', channel)
      }
    }
    return true
  }

  closeRightPanel() {
    try { localStorage.removeItem('chior-right-mode:' + this.activeId) } catch { /* Optional */ }
    this.threadId = null
    if (this.rightMode === 'thread') this.rightMode = 'members'
    this.rightOpen = false
    this.rightMobileOpen = false
  }

  openRightPanel(mode: RightPanelMode) {
    if (!this.canOpenRightPanel(mode)) return
    if (mode !== 'thread') this.threadId = null
    this.rightMode = mode
    this.rightOpen = true
    this.rightMobileOpen = true
    if (mode !== 'thread' && window.matchMedia('(min-width: 901px)').matches) {
      try { localStorage.setItem(`chior-right-mode:${this.activeId}`, mode) } catch { /* Optional */ }
    }
    if (mode === 'pins' && this.activeId) void this.refreshPins(this.activeId)
    if (mode === 'files' && this.activeId) void this.refreshFiles(this.activeId)
    if (mode === 'bookmarks') void this.refreshBookmarks()
    if (mode === 'inbox') void this.refreshInbox()
  }

  openArtifact(artifactId?: string) {
    if (artifactId) this.activeArtifactId = artifactId
    this.openRightPanel('artifacts')
  }

  async forkFromMessage(messageId: string, note?: string) {
    const forked = await forkMessage(messageId, note)
    this.messages.applyMessage(forked, true)
    this.openThread(forked.id)
    this.toast('已创建分支 Thread（自动继承原历史上下文）', 'success')
    return forked
  }

  async refreshPins(channelId: string) {
    const request = ++this.pinsRequest
    this.pinsLoading = true
    try {
      const pins = await listPins(channelId)
      if (request === this.pinsRequest && channelId === this.activeId) this.pins = pins
    } catch (error) {
      if (request === this.pinsRequest && channelId === this.activeId) this.report(error)
    } finally {
      if (request === this.pinsRequest && channelId === this.activeId) this.pinsLoading = false
    }
  }

  async pinMessage(channelId: string, messageId: string) {
    const pins = await addPin(channelId, messageId)
    if (this.activeId === channelId) this.pins = pins
    this.toast('已置顶消息', 'success')
  }

  async unpinMessage(channelId: string, messageId: string) {
    await removePin(channelId, messageId)
    if (this.activeId === channelId) this.pins = this.pins.filter(item => item.id !== messageId)
    this.toast('已取消置顶', 'info')
  }

  async refreshFiles(channelId: string) {
    const request = ++this.filesRequest
    this.filesLoading = true
    try {
      const files = await listChannelFiles(channelId)
      if (request === this.filesRequest && channelId === this.activeId) this.files = files
    } catch (error) {
      if (request === this.filesRequest && channelId === this.activeId) this.report(error)
    } finally {
      if (request === this.filesRequest && channelId === this.activeId) this.filesLoading = false
    }
  }

  async refreshBookmarks() {
    const request = ++this.bookmarksRequest
    this.bookmarksLoading = true
    try {
      const rows = await listBookmarks()
      if (request === this.bookmarksRequest) this.bookmarks = rows
    }
    catch (error) { this.report(error) }
    finally { if (request === this.bookmarksRequest) this.bookmarksLoading = false }
  }

  async toggleBookmark(message: Message) {
    if (this.bookmarkIds.has(message.id)) {
      await removeBookmark(message.id)
      this.bookmarks = this.bookmarks.filter(item => item.message.id !== message.id)
      this.toast('已取消收藏', 'info')
    } else {
      const saved = await saveBookmark(message.id)
      this.bookmarks = [saved, ...this.bookmarks.filter(item => item.message.id !== message.id)]
      this.toast('已加入收藏夹', 'success')
    }
  }

  async react(messageId: string, emoji: string) {
    const { reactions } = await toggleReaction(messageId, emoji)
    this.messages.reactions(messageId, reactions)
  }

  async regenerate(messageId: string) {
    if (!await this.confirm({
      title: '重新执行这条消息？', confirmLabel: '重新执行', danger: true,
      description: '将用原消息再次发起任务，覆盖当前回复和执行记录，不会重发追加指令。已执行的文件修改或命令不会回滚，请先确认不会重复操作。',
    })) return
    await this.messages.runAction(messageId, () => regenerateMessage(messageId))
  }

  async setBoardStatus(message: Message, board_status: BoardStatus) {
    const updated = await api(
      `/messages/${message.id}`, messageSchema, 'PATCH',
      messagePatchSchema.parse({ board_status }),
    )
    this.messages.applyMessage(updated)
  }

  async updateBoardCard(message: Message, patch: {
    board_stage?: BoardStage | null
    board_priority?: BoardPriority | null
    board_tags?: string[]
    assignee_user_id?: string | null
    assignee_bot_id?: string | null
  }) {
    const updated = await api(
      `/messages/${message.id}`, messageSchema, 'PATCH',
      messagePatchSchema.parse(patch),
    )
    this.messages.applyMessage(updated)
    if (patch.assignee_bot_id) {
      this.toast('已指派 Bot 在 Thread 中自动处理', 'success')
    } else if (patch.assignee_user_id) {
      const target = this.directory[patch.assignee_user_id]?.display_name ?? '成员'
      this.toast(`已指派任务给 ${target}`, 'success')
    }
  }

  openUserPopover(userId: string, event: MouseEvent) {
    this.popoverUser = { userId, x: event.clientX, y: event.clientY }
  }

  openLightbox(images: Attachment[], index = 0) {
    if (!images.length) return
    this.lightbox = { images, index }
  }

  jumpToCode(relPath: string, startLine?: number, endLine?: number) {
    if (!this.canOpenRightPanel('code')) return
    this.codeJumpTarget = { relPath, startLine, endLine }
    this.openRightPanel('code')
  }

  async sendSticker(channelId: string, threadId: string | null, sticker: Sticker) {
    const created = await api(`/channels/${channelId}/messages`, messageSchema, 'POST', {
      content: '',
      thread_root_id: threadId ?? null,
      sticker_id: sticker.id,
    })
    this.messages.applyMessage(created, true)
  }

  async assignBoardBot(message: Message, assignee_bot_id: string | null) {
    const updated = await api(
      `/messages/${message.id}`, messageSchema, 'PATCH',
      messagePatchSchema.parse({ assignee_bot_id }),
    )
    this.messages.applyMessage(updated)
    if (assignee_bot_id) {
      this.toast('已指派 Bot 在 Thread 中自动处理，完成后将自动标记为已处理', 'success')
    }
  }

  setReply(channelId: string, threadId: string | null, message: Message | null) {
    this.replyingTo[scopeKey(channelId, threadId)] = message
  }

  async jumpToMessage(channelId: string, messageId: string, threadRootId?: string | null) {
    this.activateChannel(channelId)
    if (threadRootId) {
      this.threadId = threadRootId
      this.openRightPanel('thread')
      if (!this.messages.findMessage(threadRootId)) await this.messages.loadDetail(threadRootId)
      await this.messages.loadAround(channelId, threadRootId, messageId)
    } else {
      await this.messages.loadAround(channelId, null, messageId)
    }
    this.highlightedId = messageId
    clearTimeout(this.highlightTimer)
    this.highlightTimer = setTimeout(() => {
      if (this.highlightedId === messageId) this.highlightedId = null
    }, 2600)
  }

  async loadMembers(channel: string, queue = false) {
    const previous = this.memberLoads.get(channel)
    if (previous) { previous.again ||= queue; return }
    const signal = this.lifetime.signal
    const job = { again: false }
    this.memberLoads.set(channel, job)
    try {
      do {
        job.again = false
        const members = await api(`/channels/${channel}/members`, memberListSchema, 'GET', undefined, signal)
        if (signal.aborted || !this.channels.some(room => room.id === channel)) return
        for (const member of members) {
          this.directory[member.id] = member
          this.presence[member.id] = { online: member.online, runtime: member.bot?.runtime_meta ?? undefined }
        }
        this.memberIds[channel] = members.map(member => member.id)
      } while (job.again)
    } catch (error) {
      if (!signal.aborted && this.channels.some(room => room.id === channel)) this.report(error)
    } finally {
      if (this.memberLoads.get(channel) === job) this.memberLoads.delete(channel)
    }
  }

  private removeMessageFromView(channelId: string, messageId: string) {
    this.messages.remove(channelId, messageId)
    this.drafts.steering.delete(messageId)
    this.pins = this.pins.filter(item => item.id !== messageId)
    this.bookmarks = this.bookmarks.filter(item => item.message.id !== messageId)
    this.selectedIds = this.selectedIds.filter(id => id !== messageId)
    if (this.threadId === messageId) this.closeThread()
  }

  async submit(channel: string, raw: SendMessageRequest) {
    const trimmed = raw.content.trim()
    if (!raw.attachments?.length && /^\/(?:reset|model|ask|status)(?:\s|$)/i.test(trimmed)) {
      const result = await runSlashCommand(channel, trimmed, raw.thread_root_id)
      if (result.created_message) this.messages.applyMessage(result.created_message, true)
      this.toast(result.message, 'success')
      return
    }
    const signal = this.lifetime.signal
    try {
      const sent = await this.outbox.send(channel, raw, signal)
      if (!sent || signal.aborted) return
      this.messages.applyMessage(sent, true)
      if (sent.thread_root_id) void this.messages.loadDetail(sent.thread_root_id, true)
    } catch (error) {
      if (!signal.aborted) this.report(error)
    }
  }

  async abort(id: string, { waitForAck = false } = {}) {
    if (!waitForAck && this.transport.send({ type: 'message.abort', message_id: id })) return
    await api(`/messages/${id}/abort`, okResponseSchema, 'POST')
    await this.messages.loadDetail(id, true)
  }

  markRead(channel: string, id: string) {
    if (document.visibilityState !== 'visible' || channel !== this.activeId) return
    const previous = this.readQueue.get(channel) ?? this.readSent.get(channel) ?? ''
    if (previous >= id) return
    this.readQueue.set(channel, id)
    if (!this.readTimer) this.readTimer = setTimeout(() => void this.flushReads(), 360)
  }

  private async flushReads() {
    this.readTimer = undefined
    const signal = this.lifetime.signal
    const entries = [...this.readQueue]
    this.readQueue.clear()
    for (const [channel, id] of entries) {
      if (signal.aborted || (this.readSent.get(channel) ?? '') >= id) continue
      this.readSent.set(channel, id)
      if (this.transport.send({ type: 'read.ack', channel_id: channel, last_read_message_id: id })) continue
      try {
        await api(`/channels/${channel}/read`, okResponseSchema, 'POST', { last_read_message_id: id }, signal)
        if (!signal.aborted) await this.syncLists()
      } catch (error) {
        if (!signal.aborted && this.readSent.get(channel) === id) this.readSent.delete(channel)
        if (!signal.aborted && !(error instanceof ApiFailure && error.status === 404)) this.report(error)
      }
    }
  }

  announceTyping(channel: string, thread?: string | null) {
    const key = scopeKey(channel, thread)
    if (Date.now() - (this.typingAt.get(key) ?? 0) < 1600) return
    if (this.transport.send({ type: 'typing', channel_id: channel, thread_root_id: thread })) this.typingAt.set(key, Date.now())
  }

  private receiveTyping(event: Extract<ClientDown, { type: 'typing' }>) {
    if (event.user_id === this.user?.id) return
    const key = scopeKey(event.channel_id, event.thread_root_id)
    const id = event.user_id
    const timerKey = `${key}/${id}`
    this.typing[key] = [...new Set([...(this.typing[key] ?? []), id])]
    clearTimeout(this.typingTimers.get(timerKey))
    this.typingTimers.set(timerKey, setTimeout(() => {
      const next = (this.typing[key] ?? []).filter(user => user !== id)
      if (next.length) this.typing[key] = next
      else delete this.typing[key]
      this.typingTimers.delete(timerKey)
    }, 4200))
  }
}
