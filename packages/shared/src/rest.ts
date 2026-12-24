import { z } from 'zod'
import {
  attachmentSchema, auditLogSchema, automationRunSchema, automationSchema, avatarUrlSchema, boardPrioritySchema, boardStageSchema,
  boardStatusSchema, bookmarkSchema, botModeSchema, botSchema,
  bridgeDeviceSchema, bridgeFsListSchema, channelFileSchema, channelPermissionOverwriteSchema, channelPermissionSchema, channelSchema,
  codeFileResponseSchema, codeQuoteBlockSchema, codeTreeResponseSchema, displayNameSchema, driverSchema, gitCommitResponseSchema,
  gitDiffResponseSchema, gitStatusResponseSchema, idSchema, imBridgeSchema, imPlatformSchema, inboxItemSchema, inviteSchema,
  localAgentStatusSchema, memberSchema, memorySchema, messageEditSchema, messageReminderSchema, messageSchema, modelIdSchema, notifyLevelSchema,
  opsLogEntrySchema, opsOverviewSchema, permissionModeSchema, policyActionSchema, policyRuleSchema, presenceStatusSchema,
  providerSchema, providerTypeSchema, pushSubscriptionInfoSchema, reactionSummarySchema, readReceiptSchema, reasoningEffortSchema, roleSchema, runtimeModelSchema,
  scheduledMessageSchema, searchHasFilterSchema, searchHitSchema, sessionInfoSchema, skillSchema,
  skillScopeSchema, stickerSchema, systemVersionSchema, timestampSchema, triggerPolicySchema, usageSummarySchema,
  usernameSchema, userSchema, webhookSchema, workDirSchema, workspaceSchema,
} from './domain.js'

const password = z.string().min(8).max(256)
const channelName = z.string().trim().min(1).max(100)
const topic = z.string().max(1000)
const systemContext = z.string().max(16_000)
export const MAX_MEMBERSHIP_IDS = 100
const members = z.array(idSchema).max(MAX_MEMBERSHIP_IDS)
const ulidPattern = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/

export const loginSchema = z.object({ username: usernameSchema, password })
export const registerSchema = loginSchema.extend({ display_name: displayNameSchema, invite_code: idSchema.optional() })
export const changePasswordSchema = z.object({
  current_password: password, new_password: password, revoke_others: z.boolean().default(true),
})
export const adminUserPatchSchema = z.object({
  is_admin: z.boolean(), disabled: z.boolean(),
}).partial()
export const adminResetPasswordSchema = z.object({ new_password: password })
export const profilePatchSchema = z.object({
  display_name: displayNameSchema, bio: z.string().max(2000), avatar_url: avatarUrlSchema,
  presence_status: presenceStatusSchema, status_text: z.string().max(120),
  dnd_until: timestampSchema.nullable(),
}).partial()
export const inviteCreateSchema = z.object({
  max_uses: z.number().int().min(1).max(1000).default(1),
  expires_at: timestampSchema.nullable().default(null),
  role_ids: z.array(idSchema).max(20).optional().default([]),
})
export const workspaceCreateSchema = z.object({
  name: displayNameSchema,
  work_dir: workDirSchema.optional().default(null),
  host_bot_id: idSchema.nullable().optional().default(null),
  host_name: z.string().trim().min(1).max(255).nullable().optional().default(null),
  icon: z.string().trim().min(1).max(16).nullable().optional().default(null),
  color: z.string().trim().min(1).max(32).nullable().optional().default(null),
  description: z.string().max(1000).default(''),
  create_default_channel: z.boolean().default(true),
})
export const workspacePatchSchema = workspaceCreateSchema.omit({ create_default_channel: true }).partial()
export const channelCreateSchema = z.object({
  type: z.enum(['public', 'private', 'board']), name: channelName, topic: topic.default(''),
  system_context: systemContext.default(''), workspace_id: idSchema.nullable().optional(),
  work_dir: workDirSchema.optional().default(null), member_ids: members.default([]),
})
export const channelPatchSchema = z.object({
  name: channelName, topic, system_context: systemContext,
  workspace_id: idSchema.nullable(), work_dir: workDirSchema, pinned_message_id: idSchema.nullable(),
  archived: z.boolean(), slow_mode_seconds: z.number().int().min(0).max(3600),
}).partial()
export const channelPreferenceSchema = z.object({
  muted: z.boolean().optional(),
  starred: z.boolean().optional(),
  notify_level: notifyLevelSchema.optional(),
}).refine(v => v.muted !== undefined || v.starred !== undefined || v.notify_level !== undefined, 'Provide muted, starred, or notify_level')
export const dmCreateSchema = z.object({ target_user_id: idSchema })
export const groupDmCreateSchema = z.object({
  member_ids: members.min(2).max(20),
  name: z.string().trim().max(100).optional(),
})
export const addMembersSchema = z.union([
  z.object({ user_id: idSchema }).transform(value => [value.user_id]),
  z.object({ member_ids: members.min(1) }).transform(value => value.member_ids),
  z.object({ user_ids: members.min(1) }).transform(value => value.user_ids),
])
export const messageFields = {
  content: z.string().max(200_000),
  thread_root_id: idSchema.nullable().optional(),
  reply_to_id: idSchema.nullable().optional(),
  board_status: boardStatusSchema.nullable().optional(),
  board_stage: boardStageSchema.nullable().optional(),
  board_priority: boardPrioritySchema.nullable().optional(),
  board_tags: z.array(z.string().trim().min(1).max(32)).max(10).optional(),
  assignee_bot_id: idSchema.nullable().optional(),
  assignee_user_id: idSchema.nullable().optional(),
  attachments: z.array(attachmentSchema).max(20).optional(),
  code_quotes: z.array(codeQuoteBlockSchema).max(5).optional(),
  sticker_id: idSchema.optional(),
}
export const hasMessageContent = (value: { content: string; attachments?: unknown[]; code_quotes?: unknown[]; sticker_id?: string }) =>
  Boolean(value.content.trim() || value.attachments?.length || value.code_quotes?.length || value.sticker_id)
export const sendMessageSchema = z.object(messageFields).refine(hasMessageContent, 'A message or attachment is required')
export const messagePatchSchema = z.object({
  content: messageFields.content.optional(),
  board_status: boardStatusSchema.nullable().optional(),
  board_stage: boardStageSchema.nullable().optional(),
  board_priority: boardPrioritySchema.nullable().optional(),
  board_tags: z.array(z.string().trim().min(1).max(32)).max(10).optional(),
  assignee_bot_id: idSchema.nullable().optional(),
  assignee_user_id: idSchema.nullable().optional(),
}).refine(value =>
  value.content !== undefined || value.board_status !== undefined || value.board_stage !== undefined
  || value.board_priority !== undefined || value.board_tags !== undefined
  || value.assignee_bot_id !== undefined || value.assignee_user_id !== undefined,
  'Provide at least one field to update')
export const pageMessagesSchema = z.object({
  before: z.string().regex(ulidPattern).optional(),
  around: z.string().regex(ulidPattern).optional(),
  thread_root_id: idSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
})
export const readAckSchema = z.object({ last_read_message_id: idSchema })
export const pinCreateSchema = z.object({ message_id: idSchema })
export const reactionToggleSchema = z.object({ emoji: z.string().trim().min(1).max(32) })
export const reactionToggleResponseSchema = z.object({ reactions: z.array(reactionSummarySchema) })
export const respondPromptSchema = z.object({
  prompt_id: idSchema.optional(),
  value: z.string().trim().min(1).max(4000),
  label: z.string().trim().min(1).max(400).optional(),
})
export const bookmarkCreateSchema = z.object({ message_id: idSchema, note: z.string().max(500).default('') })
export const searchQuerySchema = z.object({
  q: z.string().trim().max(200).default(''),
  channel_id: idSchema.optional(),
  author_id: idSchema.optional(),
  from: z.string().trim().max(64).optional(),
  after: z.coerce.number().int().nonnegative().optional(),
  before: z.coerce.number().int().nonnegative().optional(),
  has: searchHasFilterSchema.optional(),
  has_attachments: z.union([
    z.boolean(), z.enum(['true', 'false', '1', '0']).transform(value => value === 'true' || value === '1'),
  ]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
})
export const webhookCreateSchema = z.object({
  name: displayNameSchema, avatar_url: avatarUrlSchema.optional().default(null),
})
export const webhookCreatedSchema = webhookSchema.extend({ token: z.string(), url: z.string() })
export const webhookIncomingSchema = z.object({
  content: z.string().trim().min(1).max(60_000),
  username: z.string().trim().min(1).max(100).optional(),
  trigger_bots: z.boolean().default(false),
})
export const slashCommandSchema = z.object({
  command: z.string().trim().min(1).max(4000),
  thread_root_id: idSchema.nullable().optional(),
})
export const slashCommandResponseSchema = z.object({
  ok: z.literal(true), message: z.string(), created_message: messageSchema.optional(),
})

export const httpUrlSchema = z.string().max(2048).url().refine(value => {
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
  } catch { return false }
}, 'Expected an HTTP(S) base URL without credentials, query, or fragment')
export const providerCreateSchema = z.object({
  name: displayNameSchema, type: providerTypeSchema, base_url: httpUrlSchema,
  api_key: z.string().max(4096).default(''), models: z.array(z.string().min(1).max(256)).max(100).default([]),
  hermes_session_header: z.boolean().default(false),
})
export const providerPatchSchema = providerCreateSchema.partial()
export const providerDiscoverySchema = providerCreateSchema.pick({ type: true, base_url: true }).extend({
  api_key: providerCreateSchema.shape.api_key.removeDefault().optional(),
  provider_id: idSchema.optional(),
})
export const sessionModelSelectionSchema = z.object({
  model: modelIdSchema.nullable(), reasoning_effort: reasoningEffortSchema.nullable(),
})
export const sessionModelOptionSchema = z.object({
  bot_id: idSchema, display_name: z.string(), username: usernameSchema,
  default_model: z.string().nullable(), models: z.array(z.string()),
  provider_type: providerTypeSchema.nullable(), driver: driverSchema.nullable(),
  runtime_models: z.array(runtimeModelSchema),
  catalog_status: z.enum(['ready', 'unloaded', 'offline', 'unavailable', 'unsupported']),
  selection: sessionModelSelectionSchema,
})
export const sessionModelOptionsSchema = z.array(sessionModelOptionSchema)
export const sessionModelUpdateSchema = sessionModelSelectionSchema.extend({ thread_root_id: idSchema.nullable().optional() })
export type SessionModelOption = z.infer<typeof sessionModelOptionSchema>
export type SessionModelSelection = z.infer<typeof sessionModelSelectionSchema>
const botSettings = {
  trigger_policy: triggerPolicySchema.optional(), provider_id: idSchema.nullable().optional(),
  model: z.string().trim().min(1).max(256).nullable().optional(),
  system_prompt: z.string().max(60_000).optional(),
  temperature: z.number().min(0).max(2).optional(),
  context_limit: z.number().int().min(1).max(100).optional(),
  driver_hint: driverSchema.nullable().optional(),
  local_cwd: workDirSchema.optional(),
  permission_mode: permissionModeSchema.optional(),
  daily_budget_usd: z.number().nonnegative().max(10_000).nullable().optional(),
  disabled: z.boolean().optional(),
}
export const botCreateSchema = profilePatchSchema.pick({ display_name: true, bio: true, avatar_url: true }).extend({
  ...botSettings, display_name: displayNameSchema, username: usernameSchema, mode: botModeSchema,
  channel_ids: members.optional(),
})
export const botPatchSchema = profilePatchSchema.pick({ display_name: true, bio: true, avatar_url: true }).extend(botSettings)

export const messagePageSchema = z.object({ messages: z.array(messageSchema), next_before: idSchema.nullable() })
export const memberListSchema = z.array(memberSchema)
export const workspaceListSchema = z.array(workspaceSchema)
export const channelListSchema = z.array(channelSchema)
export const inviteListSchema = z.array(inviteSchema)
export const providerListSchema = z.array(providerSchema)
export const botListSchema = z.array(botSchema)
export const sessionListSchema = z.array(sessionInfoSchema)
export const pinListSchema = z.array(messageSchema)
export const bookmarkListSchema = z.array(bookmarkSchema)
export const channelFileListSchema = z.array(channelFileSchema)
export const webhookListSchema = z.array(webhookSchema)
export const searchHitListSchema = z.array(searchHitSchema)
export const bridgeDeviceListSchema = z.array(bridgeDeviceSchema)
export const fsEntryNameSchema = z.string().trim().min(1).max(128)
  .refine(value => value !== '.' && value !== '..' && !/[\\/\0]/.test(value), 'Folder name cannot contain slashes or dots')
export const fsMkdirSchema = z.object({
  path: z.string().trim().min(1).max(4096),
  name: fsEntryNameSchema,
})
export const fsDeleteSchema = z.object({
  path: z.string().trim().min(1).max(4096),
})
export const fsCloneSchema = z.object({
  path: z.string().trim().min(1).max(4096),
  repo: z.string().trim().min(1).max(512),
  dir_name: fsEntryNameSchema.optional(),
})
export const fsActionResultSchema = z.object({
  path: z.string(),
  name: z.string(),
})
export const gitStageSchema = z.object({
  paths: z.array(z.string().trim().min(1).max(4096)).max(200).optional(),
  all: z.boolean().optional(),
  unstage: z.boolean().optional(),
})
export const gitCommitSchema = z.object({
  message: z.string().trim().min(1).max(4000),
  stage_all: z.boolean().optional().default(false),
})
export const gitCheckoutSchema = z.object({
  branch: z.string().trim().min(1).max(200)
    .refine(v => !v.startsWith('-') && !/[\s~^:?*[\]\\@{}\0]/.test(v) && !v.includes('..'), 'Invalid git branch name'),
  create: z.boolean().optional().default(false),
})
export const gitDiscardSchema = z.object({
  path: z.string().trim().min(1).max(4096),
})
export const memoryCreateSchema = z.object({
  workspace_id: idSchema.nullable().optional(),
  channel_id: idSchema.nullable().optional(),
  title: z.string().trim().min(1).max(200),
  content: z.string().trim().min(1).max(16_000),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
  pinned: z.boolean().default(true),
})
export const memoryPatchSchema = z.object({
  title: z.string().trim().min(1).max(200),
  content: z.string().trim().min(1).max(16_000),
  tags: z.array(z.string().trim().min(1).max(40)).max(12),
  pinned: z.boolean(),
}).partial()
export const memoryListSchema = z.array(memorySchema)
export const councilSynthesizeSchema = z.object({
  judge_bot_id: idSchema,
  prompt: z.string().trim().max(4000).optional(),
})
export const forkMessageSchema = z.object({
  note: z.string().trim().max(2000).optional(),
})
export const automationCreateSchema = z.object({
  name: displayNameSchema,
  kind: z.enum(['cron', 'webhook_rule']),
  enabled: z.boolean().default(true),
  channel_id: idSchema,
  bot_id: idSchema,
  cron_expr: z.string().trim().max(120).nullable().optional(),
  timezone: z.string().trim().min(1).max(64).default('Asia/Shanghai'),
  webhook_id: idSchema.nullable().optional(),
  match_regex: z.string().trim().max(500).nullable().optional(),
  prompt_template: z.string().trim().min(1).max(8000),
  create_thread: z.boolean().default(false),
})
export const automationPatchSchema = automationCreateSchema.omit({ kind: true }).partial()
export const automationListSchema = z.array(automationSchema)
export const automationRunListSchema = z.array(automationRunSchema)
export const opsLogListSchema = z.array(opsLogEntrySchema)
export const pushVapidKeySchema = z.object({ public_key: z.string(), enabled: z.boolean() })
export const pushSubscribeSchema = z.object({
  endpoint: z.string().url().max(2048),
  keys: z.object({ p256dh: z.string().min(10).max(512), auth: z.string().min(10).max(512) }),
})
export const pushSubscriptionListSchema = z.array(pushSubscriptionInfoSchema)
export const policyRuleCreateSchema = z.object({
  workspace_id: idSchema.nullable().optional(),
  channel_id: idSchema.nullable().optional(),
  pattern: z.string().trim().min(1).max(300),
  action: policyActionSchema,
  description: z.string().trim().max(400).default(''),
})
export const policyRuleListSchema = z.array(policyRuleSchema)
export const skillSlugSchema = z.string().trim().toLowerCase().min(1).max(64)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, 'Slug must be lowercase letters, numbers, hyphens, or underscores')
export const skillCreateSchema = z.object({
  slug: skillSlugSchema,
  name: displayNameSchema,
  description: z.string().trim().max(400).default(''),
  prompt_body: z.string().trim().min(1).max(16_000),
  scope: skillScopeSchema.default('global'),
  workspace_id: idSchema.nullable().optional(),
})
export const skillPatchSchema = skillCreateSchema.partial()
export const skillListSchema = z.array(skillSchema)
export const imBridgeCreateSchema = z.object({
  platform: imPlatformSchema,
  name: displayNameSchema,
  channel_id: idSchema,
  enabled: z.boolean().default(true),
  config: z.object({
    bot_token: z.string().trim().max(512).optional(),
    chat_id: z.string().trim().max(128).optional(),
    webhook_url: z.string().trim().url().max(2048).optional(),
    verify_token: z.string().trim().max(256).optional(),
  }),
})
export const imBridgePatchSchema = z.object({
  name: displayNameSchema.optional(),
  enabled: z.boolean().optional(),
  config: z.object({
    bot_token: z.string().trim().max(512).optional(),
    chat_id: z.string().trim().max(128).optional(),
    webhook_url: z.string().trim().url().max(2048).optional(),
    verify_token: z.string().trim().max(256).optional(),
  }).optional(),
})
export const imBridgeListSchema = z.array(imBridgeSchema)
export const roleCreateSchema = z.object({
  name: displayNameSchema,
  color: z.string().trim().max(32).nullable().optional().default(null),
  position: z.number().int().min(0).max(1000).optional().default(10),
  permissions: z.array(channelPermissionSchema).max(32).default([]),
})
export const rolePatchSchema = roleCreateSchema.partial()
export const roleListSchema = z.array(roleSchema)
export const userRolesPutSchema = z.object({ role_ids: z.array(idSchema).max(30) })
export const channelPermissionOverwritePutSchema = z.object({
  allow: z.array(channelPermissionSchema).max(32).default([]),
  deny: z.array(channelPermissionSchema).max(32).default([]),
})
export const channelPermissionOverwriteListSchema = z.array(channelPermissionOverwriteSchema)
export const inboxItemListSchema = z.array(inboxItemSchema)
export const readReceiptListSchema = z.array(readReceiptSchema)
export const forwardMessageSchema = z.object({
  message_ids: z.array(idSchema).min(1).max(50),
  target_channel_id: idSchema,
  mode: z.enum(['single', 'merged']).default('single'),
  note: z.string().trim().max(2000).optional(),
})
export const pollCreateSchema = z.object({
  question: z.string().trim().min(1).max(500),
  options: z.array(z.string().trim().min(1).max(200)).min(2).max(12),
  multi_select: z.boolean().default(false),
  anonymous: z.boolean().default(false),
  thread_root_id: idSchema.nullable().optional(),
})
export const pollVoteSchema = z.object({
  option_index: z.number().int().min(0).max(11),
})
export const stickerCreateSchema = z.object({
  name: z.string().trim().min(1).max(100),
  pack: z.string().trim().min(1).max(100).default('默认表情包'),
  url: z.string().regex(/^\/uploads\/[a-f0-9]{32}$/),
  mime: z.string().min(1).max(128).default('image/png'),
})
export const stickerListSchema = z.array(stickerSchema)
export const messageEditListSchema = z.array(messageEditSchema)
export const scheduledMessageCreateSchema = z.object({
  channel_id: idSchema,
  thread_root_id: idSchema.nullable().optional(),
  content: z.string().trim().min(1).max(200_000),
  attachments: z.array(attachmentSchema).max(20).optional(),
  send_at: timestampSchema,
})
export const scheduledMessageListSchema = z.array(scheduledMessageSchema)
export const messageReminderCreateSchema = z.object({
  message_id: idSchema,
  remind_at: timestampSchema,
  note: z.string().trim().max(400).default(''),
})
export const messageReminderListSchema = z.array(messageReminderSchema)
export const auditLogListSchema = z.array(auditLogSchema)
export const myTaskListSchema = z.array(messageSchema.extend({ channel_name: z.string() }))
export {
  bridgeFsListSchema, localAgentStatusSchema,
  codeTreeResponseSchema, codeFileResponseSchema,
  gitStatusResponseSchema, gitDiffResponseSchema, gitCommitResponseSchema,
  memorySchema, automationSchema, automationRunSchema, opsOverviewSchema, systemVersionSchema,
  usageSummarySchema, policyRuleSchema, skillSchema, imBridgeSchema,
  roleSchema, channelPermissionOverwriteSchema, inboxItemSchema, readReceiptSchema,
  messageEditSchema, stickerSchema, scheduledMessageSchema, messageReminderSchema, auditLogSchema,
}

export const apiErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }),
})
export const authResponseSchema = z.object({ user: userSchema, token: z.string() })
export const bootstrapResponseSchema = z.object({ initialized: z.boolean() })
export const sessionResponseSchema = z.object({ initialized: z.boolean(), user: userSchema.nullable() })
export const okResponseSchema = z.object({ ok: z.literal(true) })
export const clearedSessionsResponseSchema = z.object({ ok: z.literal(true), cleared: z.number().int().nonnegative() })
export const providerTestResponseSchema = z.object({ ok: z.literal(true), models: z.array(z.string()) })
export const botCredentialsSchema = z.object({ bot_token: z.string(), connect_command: z.string() })
export const botWriteResponseSchema = botSchema.merge(botCredentialsSchema.partial())

export type ApiError = z.infer<typeof apiErrorSchema>
export type RegisterRequest = z.input<typeof registerSchema>
export type LoginRequest = z.input<typeof loginSchema>
export type AuthResponse = z.infer<typeof authResponseSchema>
export type SessionResponse = z.infer<typeof sessionResponseSchema>
export type ChangePasswordRequest = z.input<typeof changePasswordSchema>
export type AdminUserPatchRequest = z.input<typeof adminUserPatchSchema>
export type AdminResetPasswordRequest = z.input<typeof adminResetPasswordSchema>
export type SendMessageRequest = z.input<typeof sendMessageSchema>
export type CreateWorkspaceRequest = z.input<typeof workspaceCreateSchema>
export type PatchWorkspaceRequest = z.input<typeof workspacePatchSchema>
export type CreateChannelRequest = z.input<typeof channelCreateSchema>
export type CreateProviderRequest = z.input<typeof providerCreateSchema>
export type CreateBotRequest = z.input<typeof botCreateSchema>
export type BotWriteResponse = z.infer<typeof botWriteResponseSchema>
export type ProfilePatchRequest = z.input<typeof profilePatchSchema>
export type CreateInviteRequest = z.input<typeof inviteCreateSchema>
export type PatchChannelRequest = z.input<typeof channelPatchSchema>
export type ChannelPreferenceRequest = z.input<typeof channelPreferenceSchema>
export type CreateDmRequest = z.input<typeof dmCreateSchema>
export type AddMembersRequest = z.input<typeof addMembersSchema>
export type PatchMessageRequest = z.input<typeof messagePatchSchema>
export type MessagePageQuery = z.input<typeof pageMessagesSchema>
export type MessagePage = z.infer<typeof messagePageSchema>
export type ReadAckRequest = z.input<typeof readAckSchema>
export type PatchProviderRequest = z.input<typeof providerPatchSchema>
export type ProviderTestResponse = z.infer<typeof providerTestResponseSchema>
export type PatchBotRequest = z.input<typeof botPatchSchema>
export type BotCredentials = z.infer<typeof botCredentialsSchema>
export type CreateWebhookRequest = z.input<typeof webhookCreateSchema>
export type CreatedWebhook = z.infer<typeof webhookCreatedSchema>
export type SlashCommandRequest = z.input<typeof slashCommandSchema>
export type SlashCommandResponse = z.infer<typeof slashCommandResponseSchema>
