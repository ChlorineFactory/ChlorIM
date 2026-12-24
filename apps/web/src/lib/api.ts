import {
  apiErrorSchema, attachmentSchema, auditLogListSchema, automationListSchema, automationRunListSchema, automationRunSchema, automationSchema,
  bookmarkListSchema, bookmarkSchema,
  bridgeFsListSchema, channelFileListSchema, channelPermissionOverwriteListSchema, channelSchema, clearedSessionsResponseSchema,
  codeFileResponseSchema, codeTreeResponseSchema, fsActionResultSchema, gitCommitResponseSchema, gitDiffResponseSchema,
  gitStatusResponseSchema, imBridgeListSchema, imBridgeSchema, inboxItemListSchema, inboxItemSchema, localAgentStatusSchema,
  memoryListSchema, memorySchema, messageEditListSchema, messagePageSchema, messageReminderListSchema, messageReminderSchema,
  messageSchema, myTaskListSchema, okResponseSchema, opsLogListSchema, opsOverviewSchema,
  pinListSchema, policyRuleListSchema, policyRuleSchema, pushSubscriptionInfoSchema, pushSubscriptionListSchema,
  pushVapidKeySchema, reactionToggleResponseSchema, readReceiptListSchema, roleListSchema, roleSchema,
  scheduledMessageListSchema, scheduledMessageSchema, searchHitListSchema,
  sessionListSchema, sessionResponseSchema, skillListSchema, skillSchema, slashCommandResponseSchema, stickerListSchema, stickerSchema,
  steerResultSchema, systemVersionSchema, usageSummarySchema, webhookCreatedSchema, webhookListSchema,
} from '@chiorim/shared'
import type {
  Attachment, AuditLog, Automation, AutomationRun, Bookmark, BridgeFsList, Channel, ChannelFile,
  ChannelPermission, ChannelPermissionOverwrite, CodeFileResponse, CodeTreeResponse, CreatedWebhook, GitCommitResponse,
  GitDiffResponse, GitStatusResponse, ImBridge, ImPlatform, InboxItem, LocalAgentStatus, Memory, Message, MessageEdit,
  MessageReminder, NotifyLevel, OpsLogEntry, OpsOverview, PolicyAction, PolicyRule, PushSubscriptionInfo, ReactionSummary,
  ReadReceipt, Role, ScheduledMessage, SearchHasFilter, SearchHit, SendMessageRequest, SessionInfo, SessionResponse, Skill,
  SkillScope, SlashCommandResponse, SteerSubmission, Sticker, SystemVersion, UsageSummary, Webhook,
} from '@chiorim/shared'
import { ZodError } from 'zod'
import type { ZodType, ZodTypeDef } from 'zod'

export class ApiFailure extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message)
  }
}

const errors: Record<string, string> = {
  UNAUTHENTICATED: '登录已失效，请重新登录。',
  ACCOUNT_DISABLED: '该账号已被停用，请联系管理员。',
  INVALID_CREDENTIALS: '用户名或密码有误。',
  INVALID_INVITE: '邀请码无效、已过期或已用完。',
  USERNAME_TAKEN: '该用户名已被使用。',
  RATE_LIMITED: '操作过于频繁，请稍后再试。',
  UNSUPPORTED_MEDIA_TYPE: '不支持此文件类型。',
  FILE_TOO_LARGE: '文件超过上传大小限制。',
  REQUEST_TOO_LARGE: '请求超过大小限制。',
  FORBIDDEN: '权限不足，无法执行此操作。',
  DEVICE_OFFLINE: '设备已离线，请检查远程 Bridge 的连接。',
  BRIDGE_TIMEOUT: '远程设备响应超时，请稍后重试。',
  DEVICE_BUSY: '远程设备繁忙，请稍后重试。',
  BOT_DISABLED: '该 Bot 已停用。',
  LOCAL_AGENT_DISABLED: '当前服务器已关闭本机直连 Agent，请改用远程设备 Bridge 或联系管理员开启。',
}

const fieldNames: Record<string, string> = {
  avatar_url: '头像', base_url: 'Base URL', bio: '简介', display_name: '显示名称',
  name: '名称', username: '用户名', password: '密码', current_password: '当前密码',
  new_password: '新密码', temperature: 'Temperature', context_limit: '上下文条数',
  content: '消息', expires_at: '过期时间', models: '模型列表', status_text: '状态签名',
  system_context: '频道共享上下文',
}

export function errorText(error: unknown) {
  if (error instanceof ZodError) {
    const field = fieldNames[String(error.issues[0]?.path[0])]
    return field ? `请检查${field}的格式或长度。` : '请检查填写的内容。'
  }
  if (error instanceof TypeError && /fetch|network|load failed/i.test(error.message)) return '无法连接到服务器，请重试。'
  return error instanceof Error ? error.message : '操作失败，请重试。'
}

export async function api<T>(
  path: string, schema: ZodType<T, ZodTypeDef, unknown>, method = 'GET', payload?: unknown, signal?: AbortSignal,
  keepalive = false,
): Promise<T> {
  const multipart = payload instanceof FormData
  const response = await fetch('/api' + path, {
    method, credentials: 'same-origin', signal, keepalive,
    headers: payload !== undefined && !multipart ? { 'Content-Type': 'application/json' } : undefined,
    body: multipart ? payload : payload !== undefined ? JSON.stringify(payload) : undefined,
  })
  const data: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const parsed = apiErrorSchema.safeParse(data)
    if (!parsed.success) throw new ApiFailure(response.status, `请求失败（${response.status}）`)
    const { code, message } = parsed.data.error
    throw new ApiFailure(response.status, errors[code] ?? message, code)
  }
  return schema.parse(data)
}

export const getSession = (signal?: AbortSignal): Promise<SessionResponse> =>
  api('/auth/session', sessionResponseSchema, 'GET', undefined, signal)

export function upload(file: File): Promise<Attachment> {
  const body = new FormData()
  body.append('file', file)
  return api('/uploads', attachmentSchema, 'POST', body)
}

export function messages(
  channel: string,
  options: { thread?: string | null; before?: string | null; around?: string | null; limit?: number } = {},
  signal?: AbortSignal,
) {
  const query = new URLSearchParams()
  if (options.thread) query.set('thread_root_id', options.thread)
  if (options.around) query.set('around', options.around)
  else if (options.before) query.set('before', options.before)
  if (options.limit) query.set('limit', String(options.limit))
  return api(`/channels/${channel}/messages?${query}`, messagePageSchema, 'GET', undefined, signal)
}

export const sendMessage = (channel: string, payload: SendMessageRequest, signal?: AbortSignal) =>
  api(`/channels/${channel}/messages`, messageSchema, 'POST', payload, signal)

export const remove = (path: string) => api(path, okResponseSchema, 'DELETE')
export const removeMessage = (id: string, keepalive = false) =>
  api(`/messages/${id}`, okResponseSchema, 'DELETE', undefined, undefined, keepalive)

export const toggleReaction = (messageId: string, emoji: string): Promise<{ reactions: ReactionSummary[] }> =>
  api(`/messages/${messageId}/reactions`, reactionToggleResponseSchema, 'POST', { emoji })

export const regenerateMessage = (messageId: string): Promise<Message> =>
  api(`/messages/${messageId}/regenerate`, messageSchema, 'POST')

export const clientNonce = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
export const steerRun = (messageId: string, instruction: SteerSubmission) =>
  api('/messages/' + messageId + '/steer', steerResultSchema, 'POST', instruction, AbortSignal.timeout(10_000))

export const respondPrompt = (messageId: string, payload: { prompt_id?: string; value: string; label?: string }): Promise<Message> =>
  api(`/messages/${messageId}/respond`, messageSchema, 'POST', payload)

export const clearBotSessions = (botId: string, scope?: { channel_id?: string; thread_root_id?: string }) => {
  const query = new URLSearchParams()
  if (scope?.channel_id) query.set('channel_id', scope.channel_id)
  if (scope?.thread_root_id) query.set('thread_root_id', scope.thread_root_id)
  const suffix = query.size ? `?${query}` : ''
  return api(`/bots/${botId}/sessions${suffix}`, clearedSessionsResponseSchema, 'DELETE')
}

export const runSlashCommand = (channelId: string, command: string, thread_root_id?: string | null): Promise<SlashCommandResponse> =>
  api(`/channels/${channelId}/command`, slashCommandResponseSchema, 'POST', { command, thread_root_id })

export const listPins = (channelId: string): Promise<Message[]> =>
  api(`/channels/${channelId}/pins`, pinListSchema)

export const addPin = (channelId: string, message_id: string): Promise<Message[]> =>
  api(`/channels/${channelId}/pins`, pinListSchema, 'POST', { message_id })

export const removePin = (channelId: string, messageId: string) =>
  api(`/channels/${channelId}/pins/${messageId}`, okResponseSchema, 'DELETE')

export const listBookmarks = (): Promise<Bookmark[]> => api('/bookmarks', bookmarkListSchema)

export const saveBookmark = (message_id: string, note = ''): Promise<Bookmark> =>
  api('/bookmarks', bookmarkSchema, 'POST', { message_id, note })

export const removeBookmark = (messageId: string) =>
  api(`/bookmarks/${messageId}`, okResponseSchema, 'DELETE')

export const listChannelFiles = (channelId: string): Promise<ChannelFile[]> =>
  api(`/channels/${channelId}/files`, channelFileListSchema)

export const searchMessages = (params: {
  q?: string; channel_id?: string; author_id?: string; from?: string
  after?: number; before?: number; has?: SearchHasFilter; has_attachments?: boolean; limit?: number
}, signal?: AbortSignal): Promise<SearchHit[]> => {
  const query = new URLSearchParams()
  if (params.q) query.set('q', params.q)
  if (params.channel_id) query.set('channel_id', params.channel_id)
  if (params.author_id) query.set('author_id', params.author_id)
  if (params.from) query.set('from', params.from)
  if (params.after !== undefined) query.set('after', String(params.after))
  if (params.before !== undefined) query.set('before', String(params.before))
  if (params.has) query.set('has', params.has)
  if (params.has_attachments !== undefined) query.set('has_attachments', String(params.has_attachments))
  if (params.limit) query.set('limit', String(params.limit))
  return api(`/search?${query}`, searchHitListSchema, 'GET', undefined, signal)
}

export const listSessions = (): Promise<SessionInfo[]> => api('/auth/sessions', sessionListSchema)
export const revokeOtherSessions = () => api('/auth/sessions/revoke-others', okResponseSchema, 'POST')

export const listWebhooks = (channelId: string): Promise<Webhook[]> =>
  api(`/channels/${channelId}/webhooks`, webhookListSchema)
export const createWebhook = (channelId: string, name: string, avatar_url: string | null = null): Promise<CreatedWebhook> =>
  api(`/channels/${channelId}/webhooks`, webhookCreatedSchema, 'POST', { name, avatar_url })
export const deleteWebhook = (webhookId: string) => remove(`/webhooks/${webhookId}`)

export const getLocalAgentStatus = (): Promise<LocalAgentStatus> => api('/local-agents/status', localAgentStatusSchema)
export const listHostFs = (path?: string, signal?: AbortSignal): Promise<BridgeFsList> => {
  const query = path ? `?path=${encodeURIComponent(path)}` : ''
  return api(`/host/fs${query}`, bridgeFsListSchema, 'GET', undefined, signal)
}
export const mkdirHostFs = (path: string, name: string) =>
  api('/host/fs/mkdir', fsActionResultSchema, 'POST', { path, name })
export const deleteHostFs = (path: string) =>
  api(`/host/fs?path=${encodeURIComponent(path)}`, okResponseSchema, 'DELETE')
export const cloneHostRepo = (path: string, repo: string, dir_name?: string) =>
  api('/host/fs/clone', fsActionResultSchema, 'POST', { path, repo, ...(dir_name?.trim() ? { dir_name: dir_name.trim() } : {}) })
export const listBridgeFs = (botId: string, path?: string, signal?: AbortSignal): Promise<BridgeFsList> => {
  const query = path ? `?path=${encodeURIComponent(path)}` : ''
  return api(`/bridges/${botId}/fs${query}`, bridgeFsListSchema, 'GET', undefined, signal)
}

export const getCodeTree = (channelId: string, path?: string, signal?: AbortSignal): Promise<CodeTreeResponse> => {
  const query = path ? `?path=${encodeURIComponent(path)}` : ''
  return api(`/channels/${channelId}/code/tree${query}`, codeTreeResponseSchema, 'GET', undefined, signal)
}
export const getCodeFile = (channelId: string, path: string, signal?: AbortSignal): Promise<CodeFileResponse> =>
  api(`/channels/${channelId}/code/file?path=${encodeURIComponent(path)}`, codeFileResponseSchema, 'GET', undefined, signal)
export const getGitStatus = (channelId: string, signal?: AbortSignal): Promise<GitStatusResponse> =>
  api(`/channels/${channelId}/git/status`, gitStatusResponseSchema, 'GET', undefined, signal)
export const getGitDiff = (channelId: string, path?: string | null, staged = false, signal?: AbortSignal): Promise<GitDiffResponse> => {
  const query = new URLSearchParams()
  if (path) query.set('path', path)
  if (staged) query.set('staged', '1')
  const suffix = query.size ? `?${query}` : ''
  return api(`/channels/${channelId}/git/diff${suffix}`, gitDiffResponseSchema, 'GET', undefined, signal)
}
export const stageGitFiles = (channelId: string, payload: { paths?: string[]; all?: boolean; unstage?: boolean }) =>
  api(`/channels/${channelId}/git/stage`, okResponseSchema, 'POST', payload)
export const commitGit = (channelId: string, message: string, stage_all = false): Promise<GitCommitResponse> =>
  api(`/channels/${channelId}/git/commit`, gitCommitResponseSchema, 'POST', { message, stage_all })
export const checkoutGitBranch = (channelId: string, branch: string, create = false) =>
  api(`/channels/${channelId}/git/checkout`, okResponseSchema, 'POST', { branch, create })
export const discardGitFile = (channelId: string, path: string) =>
  api(`/channels/${channelId}/git/discard`, okResponseSchema, 'POST', { path })

export const listMemories = (scope: { channel_id?: string; workspace_id?: string }): Promise<Memory[]> => {
  const query = new URLSearchParams()
  if (scope.channel_id) query.set('channel_id', scope.channel_id)
  if (scope.workspace_id) query.set('workspace_id', scope.workspace_id)
  const suffix = query.size ? `?${query}` : ''
  return api(`/memories${suffix}`, memoryListSchema)
}
export const createMemory = (payload: {
  workspace_id?: string | null; channel_id?: string | null; title: string; content: string; tags?: string[]; pinned?: boolean
}): Promise<Memory> => api('/memories', memorySchema, 'POST', payload)
export const updateMemory = (id: string, payload: { title?: string; content?: string; tags?: string[]; pinned?: boolean }): Promise<Memory> =>
  api(`/memories/${id}`, memorySchema, 'PATCH', payload)
export const deleteMemory = (id: string) => remove(`/memories/${id}`)

export const synthesizeCouncil = (groupId: string, judge_bot_id: string, prompt?: string): Promise<Message> =>
  api(`/council/${groupId}/synthesize`, messageSchema, 'POST', { judge_bot_id, ...(prompt?.trim() ? { prompt: prompt.trim() } : {}) })

export const forkMessage = (messageId: string, note?: string): Promise<Message> =>
  api(`/messages/${messageId}/fork`, messageSchema, 'POST', note?.trim() ? { note: note.trim() } : {})

export const listAutomations = (): Promise<Automation[]> => api('/automations', automationListSchema)
export const createAutomation = (payload: {
  name: string; kind: 'cron' | 'webhook_rule'; enabled?: boolean; channel_id: string; bot_id: string
  cron_expr?: string | null; timezone?: string; webhook_id?: string | null; match_regex?: string | null
  prompt_template: string; create_thread?: boolean
}): Promise<Automation> => api('/automations', automationSchema, 'POST', payload)
export const updateAutomation = (id: string, payload: Record<string, unknown>): Promise<Automation> =>
  api(`/automations/${id}`, automationSchema, 'PATCH', payload)
export const deleteAutomation = (id: string) => remove(`/automations/${id}`)
export const runAutomationNow = (id: string): Promise<AutomationRun> =>
  api(`/automations/${id}/run`, automationRunSchema, 'POST')
export const listAutomationRuns = (id: string): Promise<AutomationRun[]> =>
  api(`/automations/${id}/runs`, automationRunListSchema)

export const getOpsOverview = (signal?: AbortSignal): Promise<OpsOverview> => api('/admin/ops/overview', opsOverviewSchema, 'GET', undefined, signal)
export const getOpsLogs = (limit = 100, category?: string): Promise<OpsLogEntry[]> => {
  const query = new URLSearchParams({ limit: String(limit) })
  if (category) query.set('category', category)
  return api(`/admin/ops/logs?${query}`, opsLogListSchema)
}
export const checkSystemVersion = (refresh = false): Promise<SystemVersion> =>
  api(`/admin/system/version${refresh ? '?refresh=1' : ''}`, systemVersionSchema)
export async function downloadSystemBackup() {
  const resp = await fetch('/api/admin/system/backup', { method: 'POST', credentials: 'same-origin' })
  if (!resp.ok) {
    const failure = apiErrorSchema.safeParse(await resp.json().catch(() => null))
    throw new ApiFailure(resp.status, failure.success ? failure.data.error.message : '备份下载失败（' + resp.status + '）')
  }
  const blob = await resp.blob()
  const disposition = resp.headers.get('Content-Disposition') ?? ''
  const match = /filename="([^"]+)"/.exec(disposition)
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = match?.[1] ?? 'chiorim-backup.tar.gz'
  a.click()
  URL.revokeObjectURL(url)
}

export const getPushVapidKey = () => api('/push/vapid-key', pushVapidKeySchema)
export const listPushSubscriptions = (): Promise<PushSubscriptionInfo[]> => api('/push/subscriptions', pushSubscriptionListSchema)
export const subscribePush = (payload: { endpoint: string; keys: { p256dh: string; auth: string } }): Promise<PushSubscriptionInfo> =>
  api('/push/subscribe', pushSubscriptionInfoSchema, 'POST', payload)
export const deletePushSubscription = (id: string) => remove(`/push/subscriptions/${id}`)

export const getUsageSummary = (days = 7): Promise<UsageSummary> => api(`/usage/summary?days=${days}`, usageSummarySchema)

export const listPolicyRules = (params?: { workspace_id?: string; channel_id?: string }): Promise<PolicyRule[]> => {
  const q = new URLSearchParams()
  if (params?.workspace_id) q.set('workspace_id', params.workspace_id)
  if (params?.channel_id) q.set('channel_id', params.channel_id)
  const suffix = q.toString() ? `?${q}` : ''
  return api(`/policies${suffix}`, policyRuleListSchema)
}
export const createPolicyRule = (payload: {
  workspace_id?: string | null; channel_id?: string | null; pattern: string; action: PolicyAction; description?: string
}): Promise<PolicyRule> => api('/policies', policyRuleSchema, 'POST', payload)
export const deletePolicyRule = (id: string) => remove(`/policies/${id}`)

export const listSkills = (workspaceId?: string): Promise<Skill[]> =>
  api(`/skills${workspaceId ? `?workspace_id=${encodeURIComponent(workspaceId)}` : ''}`, skillListSchema)
export const createSkill = (payload: {
  slug: string; name: string; description?: string; prompt_body: string; scope?: SkillScope; workspace_id?: string | null
}): Promise<Skill> => api('/skills', skillSchema, 'POST', payload)
export const updateSkill = (id: string, payload: Record<string, unknown>): Promise<Skill> =>
  api(`/skills/${id}`, skillSchema, 'PATCH', payload)
export const deleteSkill = (id: string) => remove(`/skills/${id}`)

export const listImBridges = (): Promise<ImBridge[]> => api('/im-bridges', imBridgeListSchema)
export const createImBridge = (payload: {
  platform: ImPlatform; name: string; channel_id: string; enabled?: boolean
  config: { bot_token?: string; chat_id?: string; webhook_url?: string; verify_token?: string }
}): Promise<ImBridge> => api('/im-bridges', imBridgeSchema, 'POST', payload)
export const updateImBridge = (id: string, payload: Record<string, unknown>): Promise<ImBridge> =>
  api(`/im-bridges/${id}`, imBridgeSchema, 'PATCH', payload)
export const deleteImBridge = (id: string) => remove(`/im-bridges/${id}`)
export const testImBridge = (id: string) => api(`/im-bridges/${id}/test`, okResponseSchema, 'POST')

// Phase A (v0.9.0): Discord Roles, Channel Permission Overwrites, Inbox, Read Receipts, Forward & Group DM
export const listRoles = (): Promise<Role[]> => api('/roles', roleListSchema)
export const createRole = (payload: { name: string; color?: string | null; position?: number; permissions: ChannelPermission[] }): Promise<Role> =>
  api('/roles', roleSchema, 'POST', payload)
export const updateRole = (id: string, payload: { name?: string; color?: string | null; position?: number; permissions?: ChannelPermission[] }): Promise<Role> =>
  api(`/roles/${id}`, roleSchema, 'PATCH', payload)
export const deleteRole = (id: string) => remove(`/roles/${id}`)
export const setUserRoles = (userId: string, role_ids: string[]) =>
  api(`/users/${userId}/roles`, okResponseSchema, 'PUT', { role_ids })

export const listChannelPermissions = (channelId: string): Promise<ChannelPermissionOverwrite[]> =>
  api(`/channels/${channelId}/permissions`, channelPermissionOverwriteListSchema)
export const putChannelPermissionOverwrite = (
  channelId: string, targetType: 'role' | 'user', targetId: string,
  payload: { allow: ChannelPermission[]; deny: ChannelPermission[] },
): Promise<ChannelPermissionOverwrite[]> =>
  api(`/channels/${channelId}/permissions/${targetType}/${targetId}`, channelPermissionOverwriteListSchema, 'PUT', payload)
export const deleteChannelPermissionOverwrite = (channelId: string, targetType: 'role' | 'user', targetId: string) =>
  remove(`/channels/${channelId}/permissions/${targetType}/${targetId}`)

export const listInbox = (params?: { unread?: boolean; kind?: string }): Promise<InboxItem[]> => {
  const q = new URLSearchParams()
  if (params?.unread) q.set('unread', '1')
  if (params?.kind) q.set('kind', params.kind)
  const suffix = q.toString() ? `?${q}` : ''
  return api(`/inbox${suffix}`, inboxItemListSchema)
}
export const markInboxRead = (id: string): Promise<InboxItem> => api(`/inbox/${id}/read`, inboxItemSchema, 'POST')
export const markAllInboxRead = () => api('/inbox/read-all', okResponseSchema, 'POST')

export const createGroupDm = (member_ids: string[], name?: string): Promise<Channel> =>
  api('/channels/group-dm', channelSchema, 'POST', { member_ids, ...(name?.trim() ? { name: name.trim() } : {}) })
export const listChannelReads = (channelId: string): Promise<ReadReceipt[]> =>
  api(`/channels/${channelId}/reads`, readReceiptListSchema)
export const updateChannelPrefs = (channelId: string, patch: { muted?: boolean; starred?: boolean; notify_level?: NotifyLevel }): Promise<Channel> =>
  api(`/channels/${channelId}/preferences`, channelSchema, 'PATCH', patch)
export const forwardMessages = (payload: {
  message_ids: string[]; target_channel_id: string; mode: 'single' | 'merged'; note?: string
}) => api('/messages/forward', messageSchema.array(), 'POST', payload)

// Phase B & C (v1.0.0): Rich IM (Polls, Stickers, Edits, Voice), My Tasks, Scheduled, Reminders, Audit Logs
export async function uploadBlob(blob: Blob, filename: string, durationMs?: number): Promise<Attachment> {
  const form = new FormData()
  form.append('file', blob, filename)
  if (durationMs !== undefined) form.append('duration_ms', String(Math.round(durationMs)))
  const resp = await fetch('/api/uploads', { method: 'POST', credentials: 'same-origin', body: form })
  if (!resp.ok) {
    const err = await resp.json().catch(() => null) as { error?: { message?: string } } | null
    throw new ApiFailure(resp.status, err?.error?.message ?? `上传失败（${resp.status}）`)
  }
  return attachmentSchema.parse(await resp.json())
}

export const createPoll = (channelId: string, payload: {
  question: string; options: string[]; multi_select?: boolean; anonymous?: boolean; thread_root_id?: string | null
}): Promise<Message> => api(`/channels/${channelId}/polls`, messageSchema, 'POST', payload)
export const votePoll = (pollId: string, option_index: number): Promise<Message> =>
  api(`/polls/${pollId}/vote`, messageSchema, 'POST', { option_index })
export const closePoll = (pollId: string): Promise<Message> =>
  api(`/polls/${pollId}/close`, messageSchema, 'POST')

export const listStickers = (): Promise<Sticker[]> => api('/stickers', stickerListSchema)
export const createSticker = (payload: { name: string; pack?: string; url: string; mime: string }): Promise<Sticker> =>
  api('/stickers', stickerSchema, 'POST', payload)
export const deleteSticker = (id: string) => remove(`/stickers/${id}`)

export const listMessageEdits = (messageId: string): Promise<MessageEdit[]> =>
  api(`/messages/${messageId}/edits`, messageEditListSchema)

export const listMyTasks = (): Promise<(Message & { channel_name: string })[]> =>
  api('/tasks/mine', myTaskListSchema)

export const listScheduledMessages = (channelId?: string): Promise<ScheduledMessage[]> =>
  api(`/scheduled-messages${channelId ? `?channel_id=${encodeURIComponent(channelId)}` : ''}`, scheduledMessageListSchema)
export const createScheduledMessage = (payload: {
  channel_id: string; thread_root_id?: string | null; content: string; attachments?: Attachment[]; send_at: number
}): Promise<ScheduledMessage> => api('/scheduled-messages', scheduledMessageSchema, 'POST', payload)
export const deleteScheduledMessage = (id: string) => remove(`/scheduled-messages/${id}`)

export const listReminders = (): Promise<MessageReminder[]> => api('/reminders', messageReminderListSchema)
export const createReminder = (payload: { message_id: string; remind_at: number; note?: string }): Promise<MessageReminder> =>
  api('/reminders', messageReminderSchema, 'POST', payload)
export const deleteReminder = (id: string) => remove(`/reminders/${id}`)

export const listAuditLogs = (limit = 100, action?: string): Promise<AuditLog[]> => {
  const q = new URLSearchParams({ limit: String(limit) })
  if (action) q.set('action', action)
  return api(`/admin/audit-logs?${q}`, auditLogListSchema)
}

export async function copyText(text: string) {
  if (navigator.clipboard) {
    await navigator.clipboard.writeText(text)
    return
  }
  const active = document.activeElement
  const field = document.createElement('textarea')
  field.value = text
  field.style.cssText = 'position:fixed;left:-9999px'
  const dialog = active?.closest('dialog') ?? document.body
  dialog.append(field)
  field.select()
  try {
    if (!document.execCommand('copy')) throw new Error('请手动复制。')
  } finally {
    field.remove()
    if (active instanceof HTMLElement) active.focus()
  }
}
