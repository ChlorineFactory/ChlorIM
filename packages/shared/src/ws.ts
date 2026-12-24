import { z } from 'zod'
import {
  bridgeFsEntrySchema, channelSchema, contextEntrySchema, idSchema, inboxItemSchema, memberSchema, messageSchema, modelIdSchema,
  promptBlockSchema, reactionSummarySchema, reasoningEffortSchema, runtimeModelCatalogSchema, runtimeSchema, senderSchema, steerRequestSchema, steerResultSchema, toolSchema, userSchema, workspaceSchema,
} from './domain.js'
import { hasMessageContent, messageFields } from './rest.js'

const scope = { channel_id: idSchema, thread_root_id: idSchema.nullable().optional() }
const ping = z.object({ type: z.literal('ping') })
const pong = z.object({ type: z.literal('pong') })
const nonce = z.string().min(1).max(128)
export const deltaSchema = z.object({
  part: z.enum(['text', 'thinking', 'tool_start', 'tool_end', 'prompt']),
  delta: z.string().max(256_000).optional(), tool: toolSchema.optional(), prompt: promptBlockSchema.optional(),
})
const validDelta = (value: z.infer<typeof deltaSchema>) =>
  value.part === 'text' || value.part === 'thinking'
    ? value.delta !== undefined
    : value.part === 'prompt'
      ? value.prompt !== undefined
      : value.tool !== undefined

export const clientUpSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('message.send'), channel_id: idSchema, ...messageFields, client_nonce: nonce.optional() }),
  z.object({ type: z.literal('message.abort'), message_id: idSchema }),
  z.object({ type: z.literal('read.ack'), channel_id: idSchema, last_read_message_id: idSchema }),
  z.object({ type: z.literal('typing'), ...scope }),
  ping,
]).refine(value => value.type !== 'message.send' || hasMessageContent(value), 'A message or attachment is required')

export const clientDownSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready'), user: userSchema, online_user_ids: z.array(idSchema), bridge_runtimes: z.record(runtimeSchema) }),
  z.object({ type: z.literal('message.created'), message: messageSchema, client_nonce: nonce.optional() }),
  deltaSchema.extend({ type: z.literal('message.delta'), ...scope, message_id: idSchema }),
  z.object({ type: z.literal('message.updated'), message: messageSchema }),
  z.object({ type: z.literal('message.deleted'), channel_id: idSchema, message_id: idSchema }),
  z.object({ type: z.literal('message.reactions'), channel_id: idSchema, message_id: idSchema, reactions: z.array(reactionSummarySchema) }),
  z.object({ type: z.literal('member.updated'), member: memberSchema }),
  z.object({ type: z.literal('member.removed'), user_id: idSchema }),
  z.object({ type: z.literal('presence.update'), user_id: idSchema, online: z.boolean(), runtime_meta: runtimeSchema.optional() }),
  z.object({ type: z.literal('typing'), ...scope, user_id: idSchema }),
  z.object({ type: z.literal('channel.updated'), channel: channelSchema }),
  z.object({ type: z.literal('channel.removed'), channel_id: idSchema }),
  z.object({ type: z.literal('workspace.updated'), workspace: workspaceSchema }),
  z.object({ type: z.literal('workspace.removed'), workspace_id: idSchema }),
  z.object({ type: z.literal('read.updated'), channel_id: idSchema, user_id: idSchema, last_read_message_id: idSchema }),
  z.object({ type: z.literal('inbox.created'), item: inboxItemSchema }),
  z.object({ type: z.literal('roles.updated') }),
  z.object({
    type: z.literal('channel.activity'),
    channel_id: idSchema,
    runs: z.array(z.object({
      bot_id: idSchema,
      bot_name: z.string(),
      triggered_by: z.string(),
      queued: z.number().int().nonnegative(),
    })),
  }),
  z.object({ type: z.literal('error'), error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }), client_nonce: nonce.optional() }),
  pong,
]).refine(value => value.type !== 'message.delta' || validDelta(value))

const externalSession = z.string().min(1).max(1024)
const bridgeTreeEntry = z.object({
  name: z.string().min(1).max(255),
  path: z.string().min(1).max(4096),
  kind: z.enum(['dir', 'file']),
  size: z.number().int().nonnegative().optional(),
})
export const bridgeUpSchema = z.discriminatedUnion('type', [
  runtimeSchema.extend({ type: z.literal('bridge.hello') }),
  z.object({ type: z.literal('models.list.result'), request_id: idSchema, catalog: runtimeModelCatalogSchema.nullable() }),
  z.object({ type: z.literal('run.steer.ready'), run_id: idSchema }),
  z.object({ type: z.literal('run.steer.result'), request_id: idSchema, status: steerResultSchema }),
  deltaSchema.extend({ type: z.literal('run.delta'), run_id: idSchema }),
  z.object({ type: z.literal('run.done'), run_id: idSchema, external_session_id: externalSession.optional() }),
  z.object({ type: z.literal('run.error'), run_id: idSchema, error: z.string().min(1).max(4000) }),
  z.object({
    type: z.literal('fs.list.result'),
    request_id: idSchema,
    path: z.string().max(4096),
    parent: z.string().max(4096).nullable(),
    entries: z.array(bridgeFsEntrySchema),
    error: z.string().max(1000).optional(),
  }),
  z.object({
    type: z.literal('fs.tree.result'),
    request_id: idSchema,
    path: z.string().max(4096),
    parent: z.string().max(4096).nullable(),
    entries: z.array(bridgeTreeEntry),
    error: z.string().max(1000).optional(),
  }),
  z.object({
    type: z.literal('fs.read.result'),
    request_id: idSchema,
    path: z.string().max(4096),
    size: z.number().int().nonnegative(),
    truncated: z.boolean(),
    binary: z.boolean(),
    content: z.string().max(1_048_576),
    error: z.string().max(1000).optional(),
  }),
  z.object({
    type: z.literal('git.exec.result'),
    channel_prefix: z.string().max(4096).optional(),
    request_id: idSchema,
    ok: z.boolean(),
    stdout: z.string().max(2_097_152),
    stderr: z.string().max(65_536),
    error: z.string().max(1000).optional(),
  }),
  z.object({
    type: z.literal('bridge.metrics'),
    cpu_load: z.number().nonnegative(),
    mem_used_pct: z.number().min(0).max(100),
    disk_free_mb: z.number().nonnegative().optional(),
    active_tasks: z.number().int().nonnegative(),
    uptime_s: z.number().int().nonnegative(),
  }),
  pong,
]).refine(value => value.type !== 'run.delta' || validDelta(value))

export const runStartSchema = z.object({
  type: z.literal('run.start'), pi_steering: z.boolean().optional(), run_id: idSchema, message_id: idSchema, ...scope,
  scope_key: z.string().min(1).max(256), prompt: z.string(), context: z.array(contextEntrySchema),
  channel_context: z.string().optional(),
  work_dir: z.string().max(4096).optional(),
  sender: senderSchema, external_session_id: externalSession.optional(),
  model: modelIdSchema.optional(), model_provider: modelIdSchema.optional(), reasoning_effort: reasoningEffortSchema.optional(),
})
export const bridgeDownSchema = z.discriminatedUnion('type', [
  senderSchema.omit({ id: true }).extend({ type: z.literal('bridge.welcome'), bot_id: idSchema }),
  runStartSchema,
  z.object({ type: z.literal('run.steer'), request_id: idSchema, run_id: idSchema, instruction: steerRequestSchema }),
  z.object({
    type: z.literal('run.input'),
    run_id: idSchema,
    prompt_id: idSchema.optional(),
    content: z.string().max(60_000),
    sender: senderSchema,
  }),
  z.object({ type: z.literal('run.abort'), run_id: idSchema }),
  z.object({ type: z.literal('models.list'), request_id: idSchema, work_dir: z.string().max(4096).optional() }),
  z.object({ type: z.literal('fs.list'), request_id: idSchema, path: z.string().max(4096).optional() }),
  z.object({ type: z.literal('fs.tree'), request_id: idSchema, path: z.string().max(4096).optional() }),
  z.object({ type: z.literal('fs.read'), request_id: idSchema, path: z.string().min(1).max(4096), max_bytes: z.number().int().min(1).max(524_288).optional() }),
  z.object({
    type: z.literal('git.exec'),
    request_id: idSchema,
    cwd: z.string().min(1).max(4096),
    op: z.enum(['status', 'diff']),
    path: z.string().max(4096).optional(),
    staged: z.boolean().optional(),
  }),
  ping,
])

export const terminalUpSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('input'), data: z.string().max(65_536) }),
  z.object({ type: z.literal('resize'), cols: z.number().int().min(20).max(500), rows: z.number().int().min(5).max(200) }),
  ping,
])
export const terminalDownSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready'), cwd: z.string(), shell: z.string(), pty: z.boolean() }),
  z.object({ type: z.literal('output'), data: z.string() }),
  z.object({ type: z.literal('exit'), code: z.number().int().nullable(), signal: z.string().nullable() }),
  z.object({ type: z.literal('error'), message: z.string() }),
  pong,
])

export type Delta = z.infer<typeof deltaSchema>
export type ClientUp = z.infer<typeof clientUpSchema>
export type ClientDown = z.infer<typeof clientDownSchema>
export type BridgeUp = z.infer<typeof bridgeUpSchema>
export type BridgeDown = z.infer<typeof bridgeDownSchema>
export type RunStart = z.infer<typeof runStartSchema>
export type TerminalUp = z.infer<typeof terminalUpSchema>
export type TerminalDown = z.infer<typeof terminalDownSchema>
