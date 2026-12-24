import { z } from 'zod'

export const userKindSchema = z.enum(['human', 'bot'])
export const presenceStatusSchema = z.enum(['online', 'busy', 'away'])
export const boardStatusSchema = z.enum(['open', 'done'])
export const boardStageSchema = z.enum(['todo', 'doing', 'review', 'done'])
export const boardPrioritySchema = z.enum(['p0', 'p1', 'p2'])
export const searchHasFilterSchema = z.enum(['image', 'audio', 'video', 'file', 'link'])
export const channelTypeSchema = z.enum(['public', 'private', 'dm', 'board'])
export const providerTypeSchema = z.enum(['openai_compat', 'anthropic', 'gemini'])
export const reasoningEffortSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/)
export const modelIdSchema = z.string().trim().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/)
export const runtimeModelSchema = z.object({
  id: modelIdSchema, label: z.string().trim().min(1).max(256),
  reasoning_efforts: z.array(reasoningEffortSchema).max(20),
  route: z.object({ provider: modelIdSchema, model: modelIdSchema }).optional(),
})
export const runtimeModelCatalogSchema = z.object({
  default_model: modelIdSchema.nullable(), models: z.array(runtimeModelSchema).max(1000),
})
export const botModeSchema = z.enum(['provider', 'local', 'bridge'])
export const triggerPolicySchema = z.enum(['mention', 'always', 'dm_only'])
export const localDriverSchema = z.enum(['claude-code', 'codex', 'antigravity', 'pi'])
export const bridgeDriverSchema = z.enum([...localDriverSchema.options, 'custom'])
export const driverSchema = z.enum([...bridgeDriverSchema.options, 'hermes'])
export const permissionModeSchema = z.enum(['readonly', 'default', 'auto'])
export const messageStatusSchema = z.enum(['queued', 'streaming', 'done', 'aborted', 'error'])
export const notifyLevelSchema = z.enum(['all', 'mentions', 'mute'])
export const ALL_CHANNEL_PERMISSIONS = [
  'view_channel',
  'send_messages',
  'attach_files',
  'add_reactions',
  'mention_everyone',
  'manage_messages',
  'manage_channel',
  'trigger_bots',
  'use_workbench',
  'git_write',
  'use_terminal',
] as const
export const channelPermissionSchema = z.enum(ALL_CHANNEL_PERMISSIONS)
export const idSchema = z.string().min(1).max(128)
export const usernameSchema = z.string().min(2).max(32).regex(/^[a-z0-9_-]+$/)
export const timestampSchema = z.number().int().nonnegative()
export const displayNameSchema = z.string().trim().min(1).max(100)
export const workDirSchema = z.string().trim().min(1).max(4096)
  .refine(value => !value.includes('\0') && !/(?:^|[\\/])\.\.(?:$|[\\/])/.test(value), 'Work directory cannot contain null bytes or parent traversal')
  .nullable()
export const avatarUrlSchema = z.string().max(2048).refine(value => {
  if (/^\/uploads\/[a-f0-9]{32}$/.test(value)) return true
  if (/^preset:[a-z0-9_-]{1,32}$/.test(value)) return true
  try { return ['https:', 'http:'].includes(new URL(value).protocol) } catch { return false }
}).nullable()

export const runtimeSchema = z.object({
  hostname: z.string().min(1).max(255),
  driver: driverSchema,
  cwd: z.string().max(4096).optional(),
  allowed_roots: z.array(z.string().max(4096)).max(64).optional(),
  version: z.string().max(128).optional(),
  session_model_options: z.boolean().optional(),
  pi_steering: z.boolean().optional(),
  interactive_input: z.boolean().optional(),
})
export const bridgeFsEntrySchema = z.object({
  name: z.string().min(1).max(255),
  path: z.string().min(1).max(4096),
  kind: z.enum(['dir', 'file']),
})
export const bridgeFsListSchema = z.object({
  path: z.string().max(4096),
  parent: z.string().max(4096).nullable(),
  entries: z.array(bridgeFsEntrySchema),
})
export const codeTreeEntrySchema = z.object({
  name: z.string().min(1).max(255),
  path: z.string().min(1).max(4096),
  rel_path: z.string().max(4096),
  kind: z.enum(['dir', 'file']),
  size: z.number().int().nonnegative().optional(),
})
export const codeTreeResponseSchema = z.object({
  root: z.string().max(4096),
  path: z.string().max(4096),
  rel_path: z.string().max(4096),
  parent_rel: z.string().max(4096).nullable(),
  remote_bot_id: idSchema.nullable(),
  entries: z.array(codeTreeEntrySchema),
})
export const codeFileResponseSchema = z.object({
  root: z.string().max(4096),
  path: z.string().max(4096),
  rel_path: z.string().max(4096),
  name: z.string().min(1).max(255),
  size: z.number().int().nonnegative(),
  truncated: z.boolean(),
  binary: z.boolean(),
  language: z.string().max(64),
  content: z.string(),
})
export const gitFileStatusSchema = z.object({
  path: z.string().min(1).max(4096),
  orig_path: z.string().max(4096).optional(),
  index_status: z.string().max(4),
  worktree_status: z.string().max(4),
  staged: z.boolean(),
  unstaged: z.boolean(),
  untracked: z.boolean(),
})
export const gitStatusResponseSchema = z.object({
  channel_prefix: z.string().max(4096).optional(),
  is_repo: z.boolean(),
  root: z.string().max(4096),
  branch: z.string().max(256).nullable(),
  upstream: z.string().max(256).nullable(),
  ahead: z.number().int().nonnegative(),
  behind: z.number().int().nonnegative(),
  clean: z.boolean(),
  files: z.array(gitFileStatusSchema),
  branches: z.array(z.string().max(256)),
})
export const gitDiffResponseSchema = z.object({
  path: z.string().max(4096).nullable(),
  staged: z.boolean(),
  diff: z.string(),
  truncated: z.boolean(),
})
export const gitCommitResponseSchema = z.object({
  ok: z.literal(true),
  hash: z.string().max(64),
  summary: z.string().max(500),
})
export const bridgeDeviceSchema = z.object({
  bot_id: idSchema,
  username: usernameSchema,
  display_name: displayNameSchema,
  online: z.boolean(),
  hostname: z.string().nullable(),
  driver: driverSchema.nullable(),
  cwd: z.string().nullable(),
  allowed_roots: z.array(z.string()),
})
export const userSchema = z.object({
  id: idSchema, kind: userKindSchema, username: usernameSchema, display_name: displayNameSchema,
  avatar_url: avatarUrlSchema, bio: z.string(), is_admin: z.boolean(), disabled: z.boolean(),
  presence_status: presenceStatusSchema, status_text: z.string(),
  dnd_until: timestampSchema.nullable().optional().default(null),
  created_at: timestampSchema,
})
export const senderSchema = userSchema.pick({ id: true, username: true, display_name: true })
export const botSummarySchema = z.object({
  owner_id: idSchema.optional(),
  mode: botModeSchema, model: z.string().nullable(), driver_hint: driverSchema.nullable(),
  runtime_meta: runtimeSchema.nullable(),
})
export const roleSummarySchema = z.object({
  id: idSchema,
  name: displayNameSchema,
  color: z.string().max(32).nullable(),
  position: z.number().int(),
})
export const roleSchema = roleSummarySchema.extend({
  is_default: z.boolean(),
  permissions: z.array(channelPermissionSchema),
  member_count: z.number().int().nonnegative().optional().default(0),
  created_at: timestampSchema,
})
export const channelPermissionOverwriteSchema = z.object({
  channel_id: idSchema,
  target_type: z.enum(['role', 'user']),
  target_id: idSchema,
  allow: z.array(channelPermissionSchema),
  deny: z.array(channelPermissionSchema),
  updated_at: timestampSchema,
})
export const memberSchema = userSchema.extend({
  online: z.boolean(),
  bot: botSummarySchema.nullable(),
  roles: z.array(roleSummarySchema).optional().default([]),
})
export const workspaceSchema = z.object({
  id: idSchema,
  name: displayNameSchema,
  icon: z.string().max(16).nullable(),
  color: z.string().max(32).nullable(),
  work_dir: workDirSchema,
  host_bot_id: idSchema.nullable(),
  host_name: z.string().max(255).nullable(),
  description: z.string(),
  created_by: idSchema,
  created_at: timestampSchema,
})
export const channelSchema = z.object({
  id: idSchema, workspace_id: idSchema.nullable(), type: channelTypeSchema, name: z.string(), topic: z.string(),
  system_context: z.string(), work_dir: workDirSchema, effective_work_dir: z.string().nullable(),
  pinned_message_id: idSchema.nullable(), pinned_count: z.number().int().nonnegative(),
  created_by: idSchema, created_at: timestampSchema, dm_peer: userSchema.nullable(),
  member_count: z.number().int().nonnegative(), unread_count: z.number().int().nonnegative(),
  last_message_at: timestampSchema.nullable(), muted: z.boolean(),
  archived_at: timestampSchema.nullable().optional().default(null),
  slow_mode_seconds: z.number().int().nonnegative().optional().default(0),
  starred: z.boolean().optional().default(false),
  notify_level: notifyLevelSchema.optional().default('all'),
  mention_count: z.number().int().nonnegative().optional().default(0),
  last_message_preview: z.string().nullable().optional().default(null),
  last_message_author: z.string().nullable().optional().default(null),
  my_permissions: z.array(channelPermissionSchema).optional().default([]),
})
export const attachmentSchema = z.object({
  url: z.string().regex(/^\/uploads\/[a-f0-9]{32}$/),
  name: z.string().min(1).max(255), mime: z.string().min(1).max(128),
  size: z.number().int().nonnegative(),
  duration_ms: z.number().int().nonnegative().optional(),
})
export const toolSchema = z.object({
  id: idSchema, name: z.string().min(1).max(256), input: z.unknown().optional(),
  output: z.unknown().optional(), status: z.enum(['running', 'done', 'error']),
})
export const promptOptionSchema = z.object({
  label: z.string().min(1).max(200),
  value: z.string().min(1).max(1000),
  style: z.enum(['primary', 'danger', 'default']).optional(),
})
export const promptBlockSchema = z.object({
  id: idSchema, responder_id: idSchema.optional(),
  kind: z.enum(['choice', 'approval']),
  title: z.string().min(1).max(2000),
  description: z.string().max(8000).optional(),
  options: z.array(promptOptionSchema).min(1).max(20),
  allow_custom: z.boolean().optional(),
  resolved_value: z.string().max(4000).optional(),
  resolved_label: z.string().max(400).optional(),
  resolved_by: z.string().max(100).optional(),
})
export const forwardItemSchema = z.object({
  message_id: idSchema,
  channel_id: idSchema,
  channel_name: z.string(),
  author_name: z.string(),
  content: z.string(),
  created_at: timestampSchema,
})
export const forwardBlockSchema = z.object({
  type: z.literal('forward'),
  title: z.string().max(200),
  items: z.array(forwardItemSchema).min(1).max(50),
})
export const linkPreviewBlockSchema = z.object({
  type: z.literal('link_preview'),
  url: z.string().max(2048),
  title: z.string().max(500),
  description: z.string().max(1000),
  site_name: z.string().max(200),
  image_url: z.string().max(2048).nullable(),
})
export const pollOptionStateSchema = z.object({
  text: z.string().min(1).max(200),
  votes: z.number().int().nonnegative(),
  user_ids: z.array(idSchema),
})
export const pollBlockSchema = z.object({
  type: z.literal('poll'),
  poll_id: idSchema,
  question: z.string().min(1).max(500),
  options: z.array(pollOptionStateSchema).min(2).max(12),
  multi_select: z.boolean(),
  anonymous: z.boolean(),
  closed_at: timestampSchema.nullable(),
  total_votes: z.number().int().nonnegative(),
})
export const codeQuoteBlockSchema = z.object({
  type: z.literal('code_quote'),
  rel_path: z.string().min(1).max(1024),
  start_line: z.number().int().positive(),
  end_line: z.number().int().positive(),
  language: z.string().max(64),
  snippet: z.string().max(16_000),
})
export const stickerBlockSchema = z.object({
  type: z.literal('sticker'),
  sticker_id: idSchema,
  name: z.string().min(1).max(100),
  url: z.string().regex(/^\/uploads\/[a-f0-9]{32}$/),
})
export const steerRequestSchema = z.object({ id: z.string().uuid().or(z.string().regex(/^[0-9a-f]{32}$/)), text: z.string().trim().min(1).max(4000) })
export const steerSubmissionSchema = steerRequestSchema.extend({ run_id: idSchema })
export type SteerSubmission = z.infer<typeof steerSubmissionSchema>
export const steerResultSchema = z.enum(['queued', 'rejected', 'unknown'])
export const steeringBlockSchema = z.object({
  type: z.literal('steering'), run_id: idSchema, sender_id: idSchema,
  entries: z.array(steerRequestSchema.extend({ status: z.union([z.literal('pending'), steerResultSchema]) })).max(16),
})
export type SteerRequest = z.infer<typeof steerRequestSchema>
export type SteerResult = z.infer<typeof steerResultSchema>
export type SteeringBlock = z.infer<typeof steeringBlockSchema>
export const blockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('thinking'), text: z.string() }),
  toolSchema.extend({ type: z.literal('tool_call') }),
  attachmentSchema.extend({ type: z.literal('attachment') }),
  promptBlockSchema.extend({ type: z.literal('prompt') }),
  forwardBlockSchema,
  linkPreviewBlockSchema,
  pollBlockSchema,
  steeringBlockSchema,
  codeQuoteBlockSchema,
  stickerBlockSchema,
])
export const inboxItemSchema = z.object({
  id: idSchema,
  user_id: idSchema,
  kind: z.enum(['mention', 'reply', 'thread', 'approval', 'task', 'reminder']),
  channel_id: idSchema,
  channel_name: z.string(),
  message_id: idSchema,
  actor_id: idSchema,
  actor_name: z.string(),
  excerpt: z.string(),
  read_at: timestampSchema.nullable(),
  created_at: timestampSchema,
})
export const readReceiptSchema = z.object({
  user_id: idSchema,
  last_read_message_id: idSchema.nullable(),
  last_read_at: timestampSchema,
})
export const reactionSummarySchema = z.object({
  emoji: z.string().min(1).max(32),
  count: z.number().int().positive(),
  user_ids: z.array(idSchema),
})
export const messageQuoteSchema = z.object({
  id: idSchema,
  author_id: idSchema,
  author_name: displayNameSchema,
  author_username: usernameSchema,
  content: z.string(),
  status: messageStatusSchema,
})
export const messageSchema = z.object({
  id: idSchema, channel_id: idSchema, thread_root_id: idSchema.nullable(),
  reply_to_id: idSchema.nullable(), reply_to: messageQuoteSchema.nullable(),
  author_id: idSchema, author: userSchema, content: z.string(), blocks: z.array(blockSchema),
  status: messageStatusSchema, error_message: z.string().nullable(),
  board_status: boardStatusSchema.nullable(),
  board_stage: boardStageSchema.nullable().optional().default(null),
  board_priority: boardPrioritySchema.nullable().optional().default(null),
  board_tags: z.array(z.string()).optional().default([]),
  webhook_name: z.string().nullable(),
  reactions: z.array(reactionSummarySchema),
  bot_hop_count: z.number().int().nonnegative(), reply_count: z.number().int().nonnegative(),
  council_group_id: idSchema.nullable().optional().default(null),
  forked_from_message_id: idSchema.nullable().optional().default(null),
  assignee_bot_id: idSchema.nullable().optional().default(null),
  assignee_user_id: idSchema.nullable().optional().default(null),
  edit_count: z.number().int().nonnegative().optional().default(0),
  created_at: timestampSchema, updated_at: timestampSchema,
})
export const messageEditSchema = z.object({
  id: idSchema,
  message_id: idSchema,
  editor_id: idSchema,
  editor_name: z.string(),
  previous_content: z.string(),
  edited_at: timestampSchema,
})
export const stickerSchema = z.object({
  id: idSchema,
  name: z.string().min(1).max(100),
  pack: z.string().min(1).max(100),
  url: z.string().regex(/^\/uploads\/[a-f0-9]{32}$/),
  mime: z.string().min(1).max(128),
  created_by: idSchema,
  created_at: timestampSchema,
})
export const scheduledMessageSchema = z.object({
  id: idSchema,
  channel_id: idSchema,
  channel_name: z.string(),
  thread_root_id: idSchema.nullable(),
  author_id: idSchema,
  content: z.string(),
  send_at: timestampSchema,
  status: z.enum(['pending', 'sent', 'cancelled']),
  created_at: timestampSchema,
})
export const messageReminderSchema = z.object({
  id: idSchema,
  user_id: idSchema,
  channel_id: idSchema,
  channel_name: z.string(),
  message_id: idSchema,
  note: z.string(),
  excerpt: z.string(),
  remind_at: timestampSchema,
  fired_at: timestampSchema.nullable(),
  created_at: timestampSchema,
})
export const auditLogSchema = z.object({
  id: idSchema,
  actor_id: idSchema,
  actor_name: z.string(),
  action: z.string(),
  target_type: z.string(),
  target_id: z.string().nullable(),
  summary: z.string(),
  created_at: timestampSchema,
})
export const bridgeMetricsSchema = z.object({
  cpu_load: z.number().nonnegative(),
  mem_used_pct: z.number().min(0).max(100),
  disk_free_mb: z.number().nonnegative().optional(),
  active_tasks: z.number().int().nonnegative(),
  uptime_s: z.number().int().nonnegative(),
  reported_at: timestampSchema,
})
export const automationSchema = z.object({
  id: idSchema,
  name: displayNameSchema,
  kind: z.enum(['cron', 'webhook_rule']),
  enabled: z.boolean(),
  channel_id: idSchema,
  channel_name: z.string(),
  bot_id: idSchema,
  bot_username: z.string(),
  bot_display_name: z.string(),
  cron_expr: z.string().nullable(),
  timezone: z.string(),
  webhook_id: idSchema.nullable(),
  match_regex: z.string().nullable(),
  prompt_template: z.string(),
  create_thread: z.boolean(),
  last_run_at: timestampSchema.nullable(),
  next_run_at: timestampSchema.nullable(),
  created_by: idSchema,
  created_at: timestampSchema,
})
export const automationRunSchema = z.object({
  id: idSchema,
  automation_id: idSchema,
  status: z.enum(['running', 'ok', 'error']),
  message_id: idSchema.nullable(),
  summary: z.string(),
  started_at: timestampSchema,
  finished_at: timestampSchema.nullable(),
})
export const opsLogEntrySchema = z.object({
  id: z.string(),
  ts: timestampSchema,
  level: z.enum(['info', 'warn', 'error']),
  category: z.enum(['bridge', 'run', 'automation', 'webhook', 'system']),
  message: z.string(),
  meta: z.record(z.unknown()).optional(),
})
export const opsOverviewSchema = z.object({
  version: z.string(),
  uptime_s: z.number().int().nonnegative(),
  memory_mb: z.object({ rss: z.number(), heap_used: z.number(), heap_total: z.number() }),
  db_size_kb: z.number().int().nonnegative(),
  clients_online: z.number().int().nonnegative(),
  active_runs: z.array(z.object({
    run_id: idSchema,
    message_id: idSchema,
    channel_id: idSchema,
    bot_id: idSchema,
    bot_username: z.string(),
    started_at: timestampSchema,
  })),
  queued_runs: z.array(z.object({
    message_id: idSchema,
    channel_id: idSchema,
    bot_id: idSchema,
    bot_username: z.string(),
    created_at: timestampSchema,
  })),
  devices: z.array(bridgeDeviceSchema.extend({
    version: z.string().nullable(),
    metrics: bridgeMetricsSchema.nullable(),
  })),
})
export const systemVersionSchema = z.object({
  current: z.string(),
  latest: z.string().nullable(),
  update_available: z.boolean(),
  release_url: z.string().nullable(),
  notes: z.string(),
  checked_at: timestampSchema,
})
export const memorySchema = z.object({
  id: idSchema,
  workspace_id: idSchema.nullable(),
  channel_id: idSchema.nullable(),
  title: z.string().trim().min(1).max(200),
  content: z.string().max(16_000),
  tags: z.array(z.string().min(1).max(40)).max(12),
  pinned: z.boolean(),
  created_by: idSchema,
  author_name: z.string(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
})
export const contextEntrySchema = z.object({
  author_username: usernameSchema, author_name: displayNameSchema, author_kind: userKindSchema,
  content: z.string(), created_at: timestampSchema,
})
export const providerSchema = z.object({
  id: idSchema, name: z.string(), type: providerTypeSchema, base_url: z.string(),
  models: z.array(z.string()), api_key_masked: z.string().nullable(), has_api_key: z.boolean(),
  hermes_session_header: z.boolean(), created_by: idSchema, created_at: timestampSchema,
})
export const botSchema = botSummarySchema.extend({
  user: userSchema, user_id: idSchema, owner_id: idSchema, trigger_policy: triggerPolicySchema,
  provider_id: idSchema.nullable(), system_prompt: z.string(), temperature: z.number(),
  context_limit: z.number().int(), local_cwd: workDirSchema.nullable().optional().default(null),
  permission_mode: permissionModeSchema.optional().default('default'),
  daily_budget_usd: z.number().nonnegative().nullable().optional().default(null),
  created_at: timestampSchema, online: z.boolean(),
})
export const pushSubscriptionInfoSchema = z.object({
  id: idSchema,
  endpoint: z.string(),
  user_agent: z.string(),
  created_at: timestampSchema,
})
export const usageLogSchema = z.object({
  id: idSchema,
  bot_id: idSchema,
  bot_username: z.string(),
  channel_id: idSchema,
  message_id: idSchema.nullable(),
  model: z.string().nullable(),
  input_tokens: z.number().int().nonnegative(),
  output_tokens: z.number().int().nonnegative(),
  duration_ms: z.number().int().nonnegative(),
  estimated_cost_usd: z.number().nonnegative(),
  created_at: timestampSchema,
})
export const usageSummarySchema = z.object({
  days: z.number().int().positive(),
  totals: z.object({
    runs: z.number().int().nonnegative(),
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
    estimated_cost_usd: z.number().nonnegative(),
    today_cost_usd: z.number().nonnegative(),
  }),
  by_bot: z.array(z.object({
    bot_id: idSchema,
    username: z.string(),
    display_name: z.string(),
    runs: z.number().int().nonnegative(),
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
    estimated_cost_usd: z.number().nonnegative(),
    today_cost_usd: z.number().nonnegative(),
    daily_budget_usd: z.number().nonnegative().nullable(),
  })),
  recent: z.array(usageLogSchema),
})
export const policyActionSchema = z.enum(['allow', 'ask', 'deny'])
export const policyRuleSchema = z.object({
  id: idSchema,
  workspace_id: idSchema.nullable(),
  channel_id: idSchema.nullable(),
  pattern: z.string().min(1).max(300),
  action: policyActionSchema,
  description: z.string(),
  created_by: idSchema,
  created_at: timestampSchema,
})
export const skillScopeSchema = z.enum(['global', 'workspace'])
export const skillSchema = z.object({
  id: idSchema,
  slug: z.string().min(1).max(64),
  name: displayNameSchema,
  description: z.string(),
  prompt_body: z.string(),
  scope: skillScopeSchema,
  workspace_id: idSchema.nullable(),
  created_by: idSchema,
  created_at: timestampSchema,
})
export const imPlatformSchema = z.enum(['telegram', 'feishu', 'discord'])
export const imBridgeSchema = z.object({
  id: idSchema,
  platform: imPlatformSchema,
  name: displayNameSchema,
  channel_id: idSchema,
  channel_name: z.string(),
  enabled: z.boolean(),
  config_summary: z.string(),
  callback_path: z.string().nullable(),
  created_by: idSchema,
  created_at: timestampSchema,
})
export const localAgentDriverStatusSchema = z.object({
  available: z.boolean(),
  binary: z.string(),
  path: z.string().nullable().optional(),
})
export const localAgentStatusSchema = z.object({
  enabled: z.boolean(),
  hostname: z.string(),
  default_cwd: z.string(),
  allowed_roots: z.array(z.string()),
  drivers: z.object({
    codex: localAgentDriverStatusSchema,
    'claude-code': localAgentDriverStatusSchema,
    antigravity: localAgentDriverStatusSchema,
    pi: localAgentDriverStatusSchema.default({ available: false, binary: 'pi', path: null }),
  }),
})
export const inviteSchema = z.object({
  code: idSchema, created_by: idSchema, max_uses: z.number().int(), used_count: z.number().int(),
  role_ids: z.array(idSchema).optional().default([]),
  expires_at: timestampSchema.nullable(), created_at: timestampSchema,
})
export const sessionInfoSchema = z.object({
  id: idSchema, user_agent: z.string(), ip_address: z.string(),
  created_at: timestampSchema, last_active_at: timestampSchema, expires_at: timestampSchema,
  current: z.boolean(),
})
export const bookmarkSchema = z.object({
  message: messageSchema, note: z.string(), created_at: timestampSchema,
})
export const channelFileSchema = z.object({
  message_id: idSchema, author: userSchema, created_at: timestampSchema, attachment: attachmentSchema,
})
export const webhookSchema = z.object({
  id: idSchema, channel_id: idSchema, name: displayNameSchema, avatar_url: avatarUrlSchema,
  created_by: idSchema, created_at: timestampSchema,
})
export const searchHitSchema = messageSchema.extend({
  channel_name: z.string(), channel_type: channelTypeSchema,
  snippet: z.string().optional(),
})

export type User = z.infer<typeof userSchema>
export type PresenceStatus = z.infer<typeof presenceStatusSchema>
export type BoardStatus = z.infer<typeof boardStatusSchema>
export type BoardStage = z.infer<typeof boardStageSchema>
export type BoardPriority = z.infer<typeof boardPrioritySchema>
export type SearchHasFilter = z.infer<typeof searchHasFilterSchema>
export type Member = z.infer<typeof memberSchema>
export type Workspace = z.infer<typeof workspaceSchema>
export type Channel = z.infer<typeof channelSchema>
export type Message = z.infer<typeof messageSchema>
export type MessageQuote = z.infer<typeof messageQuoteSchema>
export type ReactionSummary = z.infer<typeof reactionSummarySchema>
export type MessageBlock = z.infer<typeof blockSchema>
export type Attachment = z.infer<typeof attachmentSchema>
export type ToolCall = z.infer<typeof toolSchema>
export type PromptOption = z.infer<typeof promptOptionSchema>
export type PromptBlock = z.infer<typeof promptBlockSchema>
export type ContextEntry = z.infer<typeof contextEntrySchema>
export type BridgeRuntime = z.infer<typeof runtimeSchema>
export type BridgeFsEntry = z.infer<typeof bridgeFsEntrySchema>
export type BridgeFsList = z.infer<typeof bridgeFsListSchema>
export type CodeTreeEntry = z.infer<typeof codeTreeEntrySchema>
export type CodeTreeResponse = z.infer<typeof codeTreeResponseSchema>
export type CodeFileResponse = z.infer<typeof codeFileResponseSchema>
export type GitFileStatus = z.infer<typeof gitFileStatusSchema>
export type GitStatusResponse = z.infer<typeof gitStatusResponseSchema>
export type GitDiffResponse = z.infer<typeof gitDiffResponseSchema>
export type GitCommitResponse = z.infer<typeof gitCommitResponseSchema>
export type BridgeDevice = z.infer<typeof bridgeDeviceSchema>
export type DriverName = z.infer<typeof driverSchema>
export type LocalDriverName = z.infer<typeof localDriverSchema>
export type PermissionMode = z.infer<typeof permissionModeSchema>
export type LocalAgentStatus = z.infer<typeof localAgentStatusSchema>
export type Provider = z.infer<typeof providerSchema>
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>
export type RuntimeModel = z.infer<typeof runtimeModelSchema>
export type RuntimeModelCatalog = z.infer<typeof runtimeModelCatalogSchema>
export type Bot = z.infer<typeof botSchema>
export type Invite = z.infer<typeof inviteSchema>
export type SessionInfo = z.infer<typeof sessionInfoSchema>
export type Bookmark = z.infer<typeof bookmarkSchema>
export type ChannelFile = z.infer<typeof channelFileSchema>
export type Webhook = z.infer<typeof webhookSchema>
export type SearchHit = z.infer<typeof searchHitSchema>
export type Memory = z.infer<typeof memorySchema>
export type BridgeMetrics = z.infer<typeof bridgeMetricsSchema>
export type Automation = z.infer<typeof automationSchema>
export type AutomationRun = z.infer<typeof automationRunSchema>
export type OpsLogEntry = z.infer<typeof opsLogEntrySchema>
export type OpsOverview = z.infer<typeof opsOverviewSchema>
export type SystemVersion = z.infer<typeof systemVersionSchema>
export type PushSubscriptionInfo = z.infer<typeof pushSubscriptionInfoSchema>
export type UsageLog = z.infer<typeof usageLogSchema>
export type UsageSummary = z.infer<typeof usageSummarySchema>
export type PolicyAction = z.infer<typeof policyActionSchema>
export type PolicyRule = z.infer<typeof policyRuleSchema>
export type SkillScope = z.infer<typeof skillScopeSchema>
export type Skill = z.infer<typeof skillSchema>
export type ImPlatform = z.infer<typeof imPlatformSchema>
export type ImBridge = z.infer<typeof imBridgeSchema>
export type NotifyLevel = z.infer<typeof notifyLevelSchema>
export type ChannelPermission = z.infer<typeof channelPermissionSchema>
export type RoleSummary = z.infer<typeof roleSummarySchema>
export type Role = z.infer<typeof roleSchema>
export type ChannelPermissionOverwrite = z.infer<typeof channelPermissionOverwriteSchema>
export type ForwardItem = z.infer<typeof forwardItemSchema>
export type ForwardBlock = z.infer<typeof forwardBlockSchema>
export type LinkPreviewBlock = z.infer<typeof linkPreviewBlockSchema>
export type PollOptionState = z.infer<typeof pollOptionStateSchema>
export type PollBlock = z.infer<typeof pollBlockSchema>
export type CodeQuoteBlock = z.infer<typeof codeQuoteBlockSchema>
export type StickerBlock = z.infer<typeof stickerBlockSchema>
export type InboxItem = z.infer<typeof inboxItemSchema>
export type ReadReceipt = z.infer<typeof readReceiptSchema>
export type MessageEdit = z.infer<typeof messageEditSchema>
export type Sticker = z.infer<typeof stickerSchema>
export type ScheduledMessage = z.infer<typeof scheduledMessageSchema>
export type MessageReminder = z.infer<typeof messageReminderSchema>
export type AuditLog = z.infer<typeof auditLogSchema>
