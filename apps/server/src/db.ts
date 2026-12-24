import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import type { createSecretBox } from './security.js'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import type SQLite from 'better-sqlite3'
import type { BetterSQLite3Database, drizzle as BetterDrizzle } from 'drizzle-orm/better-sqlite3'
import { index, integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core'
import type { BoardPriority, BoardStage, BoardStatus, BridgeRuntime, ChannelPermission, DriverName, MessageBlock, NotifyLevel, PermissionMode, PresenceStatus, ReasoningEffort } from '@chiorim/shared'

export const users = sqliteTable('users', {
  id: text().primaryKey(), kind: text({ enum: ['human', 'bot'] }).notNull(),
  username: text().notNull().unique(), display_name: text().notNull(), avatar_url: text(),
  bio: text().notNull().default(''), password_hash: text(),
  is_admin: integer({ mode: 'boolean' }).notNull().default(false),
  disabled: integer({ mode: 'boolean' }).notNull().default(false),
  presence_status: text({ enum: ['online', 'busy', 'away'] }).$type<PresenceStatus>().notNull().default('online'),
  status_text: text().notNull().default(''),
  dnd_until: integer(),
  created_at: integer().notNull(),
})
export const uploadRecords = sqliteTable('upload_records', {
  url: text().primaryKey(), owner_id: text().notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text().notNull(), mime: text().notNull(), size: integer().notNull(),
})
export const sessions = sqliteTable('sessions', {
  id: text().primaryKey(), user_id: text().notNull().references(() => users.id, { onDelete: 'cascade' }),
  user_agent: text().notNull().default(''), ip_address: text().notNull().default(''),
  last_active_at: integer().notNull().default(0),
  expires_at: integer().notNull(), created_at: integer().notNull(),
}, t => [index('sessions_expiry').on(t.expires_at), index('sessions_user').on(t.user_id)])
export const invites = sqliteTable('invites', {
  code: text().primaryKey(), created_by: text().notNull().references(() => users.id),
  max_uses: integer().notNull().default(1), used_count: integer().notNull().default(0),
  role_ids_json: text({ mode: 'json' }).$type<string[]>().notNull().default([]),
  expires_at: integer(), created_at: integer().notNull(),
})
export const providers = sqliteTable('providers', {
  id: text().primaryKey(), name: text().notNull(), type: text({ enum: ['openai_compat', 'anthropic', 'gemini'] }).notNull(),
  base_url: text().notNull(), api_key_enc: text().notNull(), models_json: text({ mode: 'json' }).$type<string[]>().notNull(),
  hermes_session_header: integer({ mode: 'boolean' }).notNull().default(false),
  created_by: text().notNull().references(() => users.id), created_at: integer().notNull(),
})
export const bots = sqliteTable('bots', {
  user_id: text().primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  mode: text({ enum: ['provider', 'local', 'bridge'] }).notNull(),
  owner_id: text().notNull().references(() => users.id),
  trigger_policy: text({ enum: ['mention', 'always', 'dm_only'] }).notNull().default('mention'),
  provider_id: text().references(() => providers.id, { onDelete: 'set null' }),
  model: text(), system_prompt: text().notNull().default(''), temperature: real().notNull().default(0.7),
  context_limit: integer().notNull().default(20), token_hash: text().unique(),
  driver_hint: text().$type<DriverName>(), runtime_meta_json: text({ mode: 'json' }).$type<BridgeRuntime>(),
  local_cwd: text(),
  permission_mode: text({ enum: ['readonly', 'default', 'auto'] }).$type<PermissionMode>().notNull().default('default'),
  daily_budget_usd: real(),
  created_at: integer().notNull(),
})
export const workspaces = sqliteTable('workspaces', {
  id: text().primaryKey(),
  name: text().notNull(),
  icon: text(),
  color: text(),
  work_dir: text(),
  host_bot_id: text().references(() => users.id, { onDelete: 'set null' }),
  host_name: text(),
  description: text().notNull().default(''),
  created_by: text().notNull().references(() => users.id),
  created_at: integer().notNull(),
})
export const channels = sqliteTable('channels', {
  id: text().primaryKey(),
  workspace_id: text().references(() => workspaces.id, { onDelete: 'cascade' }),
  type: text({ enum: ['public', 'private', 'dm', 'board'] }).notNull(),
  name: text().notNull(), topic: text().notNull().default(''),
  system_context: text().notNull().default(''),
  work_dir: text(),
  dm_key: text().unique(),
  pinned_message_id: text().references((): AnySQLiteColumn => messages.id, { onDelete: 'set null' }),
  archived_at: integer(),
  slow_mode_seconds: integer().notNull().default(0),
  created_by: text().notNull().references(() => users.id), created_at: integer().notNull(),
}, t => [index('channels_workspace').on(t.workspace_id)])
export const channelMembers = sqliteTable('channel_members', {
  channel_id: text().notNull().references(() => channels.id, { onDelete: 'cascade' }),
  user_id: text().notNull().references(() => users.id, { onDelete: 'cascade' }),
  last_read_message_id: text(), last_read_at: integer().notNull().default(0),
  muted: integer({ mode: 'boolean' }).notNull().default(false),
  starred: integer({ mode: 'boolean' }).notNull().default(false),
  mention_count: integer().notNull().default(0),
  notify_level: text({ enum: ['all', 'mentions', 'mute'] }).$type<NotifyLevel>().notNull().default('all'),
  joined_at: integer().notNull(),
  explicit_member: integer({ mode: 'boolean' }).notNull().default(true),
}, t => [primaryKey({ columns: [t.channel_id, t.user_id] }), index('channel_members_user').on(t.user_id)])
export const messages = sqliteTable('messages', {
  id: text().primaryKey(), channel_id: text().notNull().references(() => channels.id, { onDelete: 'cascade' }),
  thread_root_id: text().references((): AnySQLiteColumn => messages.id, { onDelete: 'cascade' }),
  reply_to_id: text().references((): AnySQLiteColumn => messages.id, { onDelete: 'set null' }),
  author_id: text().notNull().references(() => users.id),
  content: text().notNull().default(''), blocks_json: text({ mode: 'json' }).$type<MessageBlock[]>().notNull().default([]),
  status: text({ enum: ['streaming', 'done', 'aborted', 'error'] }).notNull().default('done'),
  error_message: text(),
  board_status: text({ enum: ['open', 'done'] }).$type<BoardStatus>(),
  board_stage: text({ enum: ['todo', 'doing', 'review', 'done'] }).$type<BoardStage>(),
  board_priority: text({ enum: ['p0', 'p1', 'p2'] }).$type<BoardPriority>(),
  board_tags_json: text({ mode: 'json' }).$type<string[]>().notNull().default([]),
  webhook_name: text(),
  bot_hop_count: integer().notNull().default(0),
  council_group_id: text(),
  forked_from_message_id: text().references((): AnySQLiteColumn => messages.id, { onDelete: 'set null' }),
  assignee_bot_id: text().references(() => users.id, { onDelete: 'set null' }),
  assignee_user_id: text().references(() => users.id, { onDelete: 'set null' }),
  created_at: integer().notNull(), updated_at: integer().notNull(),
}, t => [
  index('messages_channel_thread_time').on(t.channel_id, t.thread_root_id, t.created_at, t.id),
  index('messages_thread_time').on(t.thread_root_id, t.created_at),
  index('messages_channel_cursor').on(t.channel_id, t.id),
  index('messages_channel_latest').on(t.channel_id, t.created_at),
  index('messages_author').on(t.author_id),
  index('messages_council_group').on(t.council_group_id),
])
export const botSessions = sqliteTable('bot_sessions', {
  bot_id: text().notNull().references(() => bots.user_id, { onDelete: 'cascade' }),
  scope_key: text().notNull(), external_session_id: text().notNull(), updated_at: integer().notNull(),
}, t => [primaryKey({ columns: [t.bot_id, t.scope_key] })])
export const sessionModels = sqliteTable('session_models', {
  user_id: text().notNull().references(() => users.id, { onDelete: 'cascade' }),
  bot_id: text().notNull().references(() => bots.user_id, { onDelete: 'cascade' }),
  channel_id: text().notNull().references(() => channels.id, { onDelete: 'cascade' }),
  thread_root_id: text().references(() => messages.id, { onDelete: 'cascade' }),
  scope_key: text().notNull(), model: text(), reasoning_effort: text().$type<ReasoningEffort>(),
}, t => [primaryKey({ columns: [t.user_id, t.scope_key, t.bot_id] })])
export const channelPins = sqliteTable('channel_pins', {
  channel_id: text().notNull().references(() => channels.id, { onDelete: 'cascade' }),
  message_id: text().notNull().references(() => messages.id, { onDelete: 'cascade' }),
  pinned_by: text().notNull().references(() => users.id),
  created_at: integer().notNull(),
}, t => [primaryKey({ columns: [t.channel_id, t.message_id] }), index('channel_pins_channel').on(t.channel_id, t.created_at)])
export const reactions = sqliteTable('reactions', {
  message_id: text().notNull().references(() => messages.id, { onDelete: 'cascade' }),
  user_id: text().notNull().references(() => users.id, { onDelete: 'cascade' }),
  emoji: text().notNull(),
  created_at: integer().notNull(),
}, t => [primaryKey({ columns: [t.message_id, t.user_id, t.emoji] }), index('reactions_message').on(t.message_id)])
export const bookmarks = sqliteTable('bookmarks', {
  user_id: text().notNull().references(() => users.id, { onDelete: 'cascade' }),
  message_id: text().notNull().references(() => messages.id, { onDelete: 'cascade' }),
  note: text().notNull().default(''),
  created_at: integer().notNull(),
}, t => [primaryKey({ columns: [t.user_id, t.message_id] }), index('bookmarks_user').on(t.user_id, t.created_at)])
export const webhooks = sqliteTable('webhooks', {
  id: text().primaryKey(),
  channel_id: text().notNull().references(() => channels.id, { onDelete: 'cascade' }),
  name: text().notNull(),
  avatar_url: text(),
  token_hash: text().notNull().unique(),
  created_by: text().notNull().references(() => users.id),
  created_at: integer().notNull(),
}, t => [index('webhooks_channel').on(t.channel_id)])
export const queuedRuns = sqliteTable('queued_runs', {
  message_id: text().primaryKey().references(() => messages.id, { onDelete: 'cascade' }),
  bot_id: text().notNull().references(() => users.id, { onDelete: 'cascade' }),
  channel_id: text().notNull().references(() => channels.id, { onDelete: 'cascade' }),
  source_message_id: text().notNull().references(() => messages.id, { onDelete: 'cascade' }),
  sender_id: text().notNull().references(() => users.id, { onDelete: 'cascade' }),
  created_at: integer().notNull(),
}, t => [index('queued_runs_bot').on(t.bot_id, t.created_at)])
export const workspaceMemories = sqliteTable('workspace_memories', {
  id: text().primaryKey(),
  workspace_id: text().references(() => workspaces.id, { onDelete: 'cascade' }),
  channel_id: text().references(() => channels.id, { onDelete: 'cascade' }),
  title: text().notNull(),
  content: text().notNull(),
  tags_json: text({ mode: 'json' }).$type<string[]>().notNull().default([]),
  pinned: integer({ mode: 'boolean' }).notNull().default(true),
  created_by: text().notNull().references(() => users.id),
  created_at: integer().notNull(),
  updated_at: integer().notNull(),
}, t => [index('workspace_memories_scope').on(t.workspace_id, t.channel_id, t.pinned)])
export const automations = sqliteTable('automations', {
  id: text().primaryKey(),
  name: text().notNull(),
  kind: text({ enum: ['cron', 'webhook_rule'] }).notNull(),
  enabled: integer({ mode: 'boolean' }).notNull().default(true),
  channel_id: text().notNull().references(() => channels.id, { onDelete: 'cascade' }),
  bot_id: text().notNull().references(() => users.id, { onDelete: 'cascade' }),
  cron_expr: text(),
  timezone: text().notNull().default('Asia/Shanghai'),
  webhook_id: text().references(() => webhooks.id, { onDelete: 'cascade' }),
  match_regex: text(),
  prompt_template: text().notNull(),
  create_thread: integer({ mode: 'boolean' }).notNull().default(false),
  last_run_at: integer(),
  next_run_at: integer(),
  created_by: text().notNull().references(() => users.id),
  created_at: integer().notNull(),
}, t => [index('automations_due').on(t.kind, t.enabled, t.next_run_at)])
export const automationRuns = sqliteTable('automation_runs', {
  id: text().primaryKey(),
  automation_id: text().notNull().references(() => automations.id, { onDelete: 'cascade' }),
  status: text({ enum: ['running', 'ok', 'error'] }).notNull(),
  message_id: text().references(() => messages.id, { onDelete: 'set null' }),
  summary: text().notNull().default(''),
  started_at: integer().notNull(),
  finished_at: integer(),
}, t => [index('automation_runs_auto').on(t.automation_id, t.started_at)])
export const pushSubscriptions = sqliteTable('push_subscriptions', {
  id: text().primaryKey(),
  user_id: text().notNull().references(() => users.id, { onDelete: 'cascade' }),
  endpoint: text().notNull().unique(),
  p256dh: text().notNull(),
  auth: text().notNull(),
  user_agent: text().notNull().default(''),
  created_at: integer().notNull(),
})
export const usageLogs = sqliteTable('usage_logs', {
  id: text().primaryKey(),
  bot_id: text().notNull().references(() => users.id, { onDelete: 'cascade' }),
  channel_id: text().notNull().references(() => channels.id, { onDelete: 'cascade' }),
  message_id: text().references(() => messages.id, { onDelete: 'set null' }),
  model: text(),
  input_tokens: integer().notNull().default(0),
  output_tokens: integer().notNull().default(0),
  duration_ms: integer().notNull().default(0),
  estimated_cost_usd: real().notNull().default(0),
  created_at: integer().notNull(),
}, t => [index('usage_logs_time').on(t.created_at, t.bot_id)])
export const policyRules = sqliteTable('policy_rules', {
  id: text().primaryKey(),
  workspace_id: text().references(() => workspaces.id, { onDelete: 'cascade' }),
  channel_id: text().references(() => channels.id, { onDelete: 'cascade' }),
  pattern: text().notNull(),
  action: text({ enum: ['allow', 'ask', 'deny'] }).notNull(),
  description: text().notNull().default(''),
  created_by: text().notNull().references(() => users.id),
  created_at: integer().notNull(),
})
export const skills = sqliteTable('skills', {
  id: text().primaryKey(),
  slug: text().notNull().unique(),
  name: text().notNull(),
  description: text().notNull().default(''),
  prompt_body: text().notNull(),
  scope: text({ enum: ['global', 'workspace'] }).notNull().default('global'),
  workspace_id: text().references(() => workspaces.id, { onDelete: 'cascade' }),
  created_by: text().notNull().references(() => users.id),
  created_at: integer().notNull(),
})
export const imBridges = sqliteTable('im_bridges', {
  id: text().primaryKey(),
  platform: text({ enum: ['telegram', 'feishu', 'discord'] }).notNull(),
  name: text().notNull(),
  channel_id: text().notNull().references(() => channels.id, { onDelete: 'cascade' }),
  config_enc: text().notNull(),
  enabled: integer({ mode: 'boolean' }).notNull().default(true),
  created_by: text().notNull().references(() => users.id),
  created_at: integer().notNull(),
})
export const roles = sqliteTable('roles', {
  id: text().primaryKey(),
  name: text().notNull(),
  color: text(),
  position: integer().notNull().default(0),
  is_default: integer({ mode: 'boolean' }).notNull().default(false),
  permissions_json: text({ mode: 'json' }).$type<ChannelPermission[]>().notNull().default([]),
  created_at: integer().notNull(),
})
export const userRoles = sqliteTable('user_roles', {
  user_id: text().notNull().references(() => users.id, { onDelete: 'cascade' }),
  role_id: text().notNull().references(() => roles.id, { onDelete: 'cascade' }),
  assigned_at: integer().notNull(),
}, t => [primaryKey({ columns: [t.user_id, t.role_id] }), index('user_roles_role').on(t.role_id)])
export const channelPermissionOverwrites = sqliteTable('channel_permission_overwrites', {
  channel_id: text().notNull().references(() => channels.id, { onDelete: 'cascade' }),
  target_type: text({ enum: ['role', 'user'] }).notNull(),
  target_id: text().notNull(),
  allow_json: text({ mode: 'json' }).$type<ChannelPermission[]>().notNull().default([]),
  deny_json: text({ mode: 'json' }).$type<ChannelPermission[]>().notNull().default([]),
  updated_at: integer().notNull(),
}, t => [primaryKey({ columns: [t.channel_id, t.target_type, t.target_id] })])
export const inboxItems = sqliteTable('inbox_items', {
  id: text().primaryKey(),
  user_id: text().notNull().references(() => users.id, { onDelete: 'cascade' }),
  kind: text({ enum: ['mention', 'reply', 'thread', 'approval', 'task', 'reminder'] }).notNull(),
  channel_id: text().notNull().references(() => channels.id, { onDelete: 'cascade' }),
  message_id: text().notNull().references(() => messages.id, { onDelete: 'cascade' }),
  actor_id: text().notNull().references(() => users.id, { onDelete: 'cascade' }),
  excerpt: text().notNull().default(''),
  read_at: integer(),
  created_at: integer().notNull(),
}, t => [index('inbox_items_user').on(t.user_id, t.read_at, t.created_at)])
export const messageEdits = sqliteTable('message_edits', {
  id: text().primaryKey(),
  message_id: text().notNull().references(() => messages.id, { onDelete: 'cascade' }),
  editor_id: text().notNull().references(() => users.id, { onDelete: 'cascade' }),
  previous_content: text().notNull(),
  edited_at: integer().notNull(),
}, t => [index('message_edits_msg').on(t.message_id, t.edited_at)])
export const linkPreviews = sqliteTable('link_previews', {
  url: text().primaryKey(),
  title: text().notNull().default(''),
  description: text().notNull().default(''),
  site_name: text().notNull().default(''),
  image_url: text(),
  fetched_at: integer().notNull(),
})
export const polls = sqliteTable('polls', {
  id: text().primaryKey(),
  message_id: text().notNull().unique().references(() => messages.id, { onDelete: 'cascade' }),
  channel_id: text().notNull().references(() => channels.id, { onDelete: 'cascade' }),
  question: text().notNull(),
  options_json: text({ mode: 'json' }).$type<string[]>().notNull(),
  multi_select: integer({ mode: 'boolean' }).notNull().default(false),
  anonymous: integer({ mode: 'boolean' }).notNull().default(false),
  closed_at: integer(),
  created_by: text().notNull().references(() => users.id),
  created_at: integer().notNull(),
})
export const pollVotes = sqliteTable('poll_votes', {
  poll_id: text().notNull().references(() => polls.id, { onDelete: 'cascade' }),
  option_index: integer().notNull(),
  user_id: text().notNull().references(() => users.id, { onDelete: 'cascade' }),
  created_at: integer().notNull(),
}, t => [primaryKey({ columns: [t.poll_id, t.option_index, t.user_id] })])
export const stickers = sqliteTable('stickers', {
  id: text().primaryKey(),
  name: text().notNull(),
  pack: text().notNull().default('默认表情包'),
  url: text().notNull(),
  mime: text().notNull(),
  created_by: text().notNull().references(() => users.id),
  created_at: integer().notNull(),
})
export const auditLogs = sqliteTable('audit_logs', {
  id: text().primaryKey(),
  actor_id: text().notNull().references(() => users.id, { onDelete: 'cascade' }),
  action: text().notNull(),
  target_type: text().notNull(),
  target_id: text(),
  summary: text().notNull(),
  created_at: integer().notNull(),
}, t => [index('audit_logs_time').on(t.created_at)])
export const scheduledMessages = sqliteTable('scheduled_messages', {
  id: text().primaryKey(),
  channel_id: text().notNull().references(() => channels.id, { onDelete: 'cascade' }),
  thread_root_id: text().references(() => messages.id, { onDelete: 'cascade' }),
  author_id: text().notNull().references(() => users.id, { onDelete: 'cascade' }),
  content: text().notNull(),
  blocks_json: text({ mode: 'json' }).$type<MessageBlock[]>().notNull().default([]),
  send_at: integer().notNull(),
  status: text({ enum: ['pending', 'sent', 'cancelled'] }).notNull().default('pending'),
  created_at: integer().notNull(),
}, t => [index('scheduled_messages_due').on(t.status, t.send_at)])
export const messageReminders = sqliteTable('message_reminders', {
  id: text().primaryKey(),
  user_id: text().notNull().references(() => users.id, { onDelete: 'cascade' }),
  channel_id: text().notNull().references(() => channels.id, { onDelete: 'cascade' }),
  message_id: text().notNull().references(() => messages.id, { onDelete: 'cascade' }),
  note: text().notNull().default(''),
  remind_at: integer().notNull(),
  fired_at: integer(),
  created_at: integer().notNull(),
}, t => [index('message_reminders_due').on(t.fired_at, t.remind_at)])

const migrations = [`
CREATE TABLE users (
  id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('human','bot')),
  username TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL, avatar_url TEXT, bio TEXT NOT NULL DEFAULT '',
  password_hash TEXT, is_admin INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE TABLE invites (
  code TEXT PRIMARY KEY NOT NULL, created_by TEXT NOT NULL REFERENCES users(id),
  max_uses INTEGER NOT NULL DEFAULT 1, used_count INTEGER NOT NULL DEFAULT 0, expires_at INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE providers (
  id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('openai_compat','anthropic','gemini')), base_url TEXT NOT NULL,
  api_key_enc TEXT NOT NULL, models_json TEXT NOT NULL, hermes_session_header INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL
);
CREATE TABLE bots (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK(mode IN ('provider','bridge')), owner_id TEXT NOT NULL REFERENCES users(id),
  trigger_policy TEXT NOT NULL DEFAULT 'mention' CHECK(trigger_policy IN ('mention','always','dm_only')),
  provider_id TEXT REFERENCES providers(id) ON DELETE SET NULL, model TEXT, system_prompt TEXT NOT NULL DEFAULT '',
  temperature REAL NOT NULL DEFAULT 0.7, context_limit INTEGER NOT NULL DEFAULT 20, token_hash TEXT UNIQUE,
  driver_hint TEXT, runtime_meta_json TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE channels (
  id TEXT PRIMARY KEY NOT NULL, type TEXT NOT NULL CHECK(type IN ('public','private','dm','board')),
  name TEXT NOT NULL, topic TEXT NOT NULL DEFAULT '', dm_key TEXT UNIQUE,
  pinned_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  created_by TEXT NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL
);
CREATE TABLE channel_members (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, last_read_message_id TEXT,
  last_read_at INTEGER NOT NULL DEFAULT 0, joined_at INTEGER NOT NULL, PRIMARY KEY(channel_id,user_id)
);
CREATE INDEX channel_members_user ON channel_members(user_id);
CREATE TABLE messages (
  id TEXT PRIMARY KEY NOT NULL, channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  thread_root_id TEXT REFERENCES messages(id) ON DELETE CASCADE, author_id TEXT NOT NULL REFERENCES users(id),
  content TEXT NOT NULL DEFAULT '', blocks_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'done' CHECK(status IN ('streaming','done','aborted','error')),
  error_message TEXT, bot_hop_count INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX messages_channel_thread_time ON messages(channel_id,thread_root_id,created_at,id);
CREATE INDEX messages_thread_time ON messages(thread_root_id,created_at);
CREATE INDEX messages_channel_cursor ON messages(channel_id,id);
CREATE INDEX messages_author ON messages(author_id);
CREATE TABLE bot_sessions (
  bot_id TEXT NOT NULL REFERENCES bots(user_id) ON DELETE CASCADE, scope_key TEXT NOT NULL,
  external_session_id TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(bot_id,scope_key)
);
`, `
ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN presence_status TEXT NOT NULL DEFAULT 'online' CHECK(presence_status IN ('online','busy','away'));
ALTER TABLE users ADD COLUMN status_text TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN ip_address TEXT NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN last_active_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX sessions_user ON sessions(user_id);
ALTER TABLE channels ADD COLUMN system_context TEXT NOT NULL DEFAULT '';
ALTER TABLE channel_members ADD COLUMN muted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN reply_to_id TEXT REFERENCES messages(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN board_status TEXT CHECK(board_status IN ('open','done'));
ALTER TABLE messages ADD COLUMN webhook_name TEXT;
CREATE TABLE channel_pins (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  pinned_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(channel_id, message_id)
);
CREATE INDEX channel_pins_channel ON channel_pins(channel_id, created_at);
INSERT OR IGNORE INTO channel_pins (channel_id, message_id, pinned_by, created_at)
  SELECT id, pinned_message_id, created_by, created_at FROM channels WHERE pinned_message_id IS NOT NULL;
CREATE TABLE reactions (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(message_id, user_id, emoji)
);
CREATE INDEX reactions_message ON reactions(message_id);
CREATE TABLE bookmarks (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, message_id)
);
CREATE INDEX bookmarks_user ON bookmarks(user_id, created_at);
CREATE TABLE webhooks (
  id TEXT PRIMARY KEY NOT NULL,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  avatar_url TEXT,
  token_hash TEXT UNIQUE NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX webhooks_channel ON webhooks(channel_id);
`, `
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  icon TEXT,
  color TEXT,
  work_dir TEXT,
  description TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
);
ALTER TABLE channels ADD COLUMN workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE;
ALTER TABLE channels ADD COLUMN work_dir TEXT;
CREATE INDEX channels_workspace ON channels(workspace_id);
`, `
ALTER TABLE workspaces ADD COLUMN host_bot_id TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE workspaces ADD COLUMN host_name TEXT;
CREATE TABLE queued_runs (
  message_id TEXT PRIMARY KEY NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  bot_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  source_message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
CREATE INDEX queued_runs_bot ON queued_runs(bot_id, created_at);
`, `
CREATE TABLE bots_v5 (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK(mode IN ('provider','local','bridge')),
  owner_id TEXT NOT NULL REFERENCES users(id),
  trigger_policy TEXT NOT NULL DEFAULT 'mention' CHECK(trigger_policy IN ('mention','always','dm_only')),
  provider_id TEXT REFERENCES providers(id) ON DELETE SET NULL,
  model TEXT,
  system_prompt TEXT NOT NULL DEFAULT '',
  temperature REAL NOT NULL DEFAULT 0.7,
  context_limit INTEGER NOT NULL DEFAULT 20,
  token_hash TEXT UNIQUE,
  driver_hint TEXT,
  runtime_meta_json TEXT,
  local_cwd TEXT,
  permission_mode TEXT NOT NULL DEFAULT 'default' CHECK(permission_mode IN ('readonly','default','auto')),
  created_at INTEGER NOT NULL
);
INSERT INTO bots_v5 (user_id, mode, owner_id, trigger_policy, provider_id, model, system_prompt, temperature, context_limit, token_hash, driver_hint, runtime_meta_json, created_at)
  SELECT user_id, mode, owner_id, trigger_policy, provider_id, model, system_prompt, temperature, context_limit, token_hash, driver_hint, runtime_meta_json, created_at FROM bots;
DROP TABLE bots;
ALTER TABLE bots_v5 RENAME TO bots;
`, `
CREATE TABLE workspace_memories (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id TEXT REFERENCES channels(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  pinned INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX workspace_memories_scope ON workspace_memories(workspace_id, channel_id, pinned);
ALTER TABLE messages ADD COLUMN council_group_id TEXT;
ALTER TABLE messages ADD COLUMN forked_from_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL;
CREATE INDEX messages_council_group ON messages(council_group_id);
`, `
CREATE TABLE automations (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('cron', 'webhook_rule')),
  enabled INTEGER NOT NULL DEFAULT 1,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  bot_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cron_expr TEXT,
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  webhook_id TEXT REFERENCES webhooks(id) ON DELETE CASCADE,
  match_regex TEXT,
  prompt_template TEXT NOT NULL,
  create_thread INTEGER NOT NULL DEFAULT 0,
  last_run_at INTEGER,
  next_run_at INTEGER,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX automations_due ON automations(kind, enabled, next_run_at);
CREATE TABLE automation_runs (
  id TEXT PRIMARY KEY NOT NULL,
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('running', 'ok', 'error')),
  message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  summary TEXT NOT NULL DEFAULT '',
  started_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX automation_runs_auto ON automation_runs(automation_id, started_at);
ALTER TABLE messages ADD COLUMN assignee_bot_id TEXT REFERENCES users(id) ON DELETE SET NULL;
`, `
CREATE TABLE push_subscriptions (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT UNIQUE NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE usage_logs (
  id TEXT PRIMARY KEY NOT NULL,
  bot_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  model TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX usage_logs_time ON usage_logs(created_at, bot_id);
CREATE TABLE policy_rules (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id TEXT REFERENCES channels(id) ON DELETE CASCADE,
  pattern TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('allow', 'ask', 'deny')),
  description TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
);
CREATE TABLE skills (
  id TEXT PRIMARY KEY NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  prompt_body TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'global' CHECK(scope IN ('global', 'workspace')),
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
);
CREATE TABLE im_bridges (
  id TEXT PRIMARY KEY NOT NULL,
  platform TEXT NOT NULL CHECK(platform IN ('telegram', 'feishu', 'discord')),
  name TEXT NOT NULL,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  config_enc TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
);
ALTER TABLE bots ADD COLUMN daily_budget_usd REAL;
`, `
CREATE TABLE roles (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  color TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0,
  permissions_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);
INSERT OR IGNORE INTO roles (id, name, color, position, is_default, permissions_json, created_at)
VALUES (
  'everyone',
  '@everyone',
  NULL,
  0,
  1,
  '["view_channel","send_messages","attach_files","add_reactions","trigger_bots","use_workbench"]',
  CAST(strftime('%s','now') AS INTEGER) * 1000
);
CREATE TABLE user_roles (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  assigned_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, role_id)
);
CREATE INDEX user_roles_role ON user_roles(role_id);
CREATE TABLE channel_permission_overwrites (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK(target_type IN ('role', 'user')),
  target_id TEXT NOT NULL,
  allow_json TEXT NOT NULL DEFAULT '[]',
  deny_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(channel_id, target_type, target_id)
);
ALTER TABLE invites ADD COLUMN role_ids_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE channels ADD COLUMN archived_at INTEGER;
ALTER TABLE channels ADD COLUMN slow_mode_seconds INTEGER NOT NULL DEFAULT 0;
ALTER TABLE channel_members ADD COLUMN starred INTEGER NOT NULL DEFAULT 0;
ALTER TABLE channel_members ADD COLUMN mention_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE channel_members ADD COLUMN notify_level TEXT NOT NULL DEFAULT 'all' CHECK(notify_level IN ('all', 'mentions', 'mute'));
ALTER TABLE users ADD COLUMN dnd_until INTEGER;
CREATE TABLE inbox_items (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('mention', 'reply', 'thread', 'approval')),
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  excerpt TEXT NOT NULL DEFAULT '',
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX inbox_items_user ON inbox_items(user_id, read_at, created_at);
`, `
ALTER TABLE messages ADD COLUMN assignee_user_id TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN board_stage TEXT CHECK(board_stage IN ('todo', 'doing', 'review', 'done'));
ALTER TABLE messages ADD COLUMN board_priority TEXT CHECK(board_priority IN ('p0', 'p1', 'p2'));
ALTER TABLE messages ADD COLUMN board_tags_json TEXT NOT NULL DEFAULT '[]';
UPDATE messages SET board_stage = CASE WHEN board_status = 'done' THEN 'done' WHEN board_status = 'open' THEN 'todo' ELSE NULL END;

CREATE TABLE inbox_items_v10 (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('mention', 'reply', 'thread', 'approval', 'task', 'reminder')),
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  excerpt TEXT NOT NULL DEFAULT '',
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
INSERT INTO inbox_items_v10 SELECT * FROM inbox_items;
DROP TABLE inbox_items;
ALTER TABLE inbox_items_v10 RENAME TO inbox_items;
CREATE INDEX inbox_items_user ON inbox_items(user_id, read_at, created_at);

CREATE TABLE message_edits (
  id TEXT PRIMARY KEY NOT NULL,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  editor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  previous_content TEXT NOT NULL,
  edited_at INTEGER NOT NULL
);
CREATE INDEX message_edits_msg ON message_edits(message_id, edited_at);

CREATE TABLE link_previews (
  url TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  site_name TEXT NOT NULL DEFAULT '',
  image_url TEXT,
  fetched_at INTEGER NOT NULL
);

CREATE TABLE polls (
  id TEXT PRIMARY KEY NOT NULL,
  message_id TEXT UNIQUE NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  options_json TEXT NOT NULL,
  multi_select INTEGER NOT NULL DEFAULT 0,
  anonymous INTEGER NOT NULL DEFAULT 0,
  closed_at INTEGER,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
);

CREATE TABLE poll_votes (
  poll_id TEXT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  option_index INTEGER NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (poll_id, option_index, user_id)
);

CREATE TABLE stickers (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  pack TEXT NOT NULL DEFAULT '默认表情包',
  url TEXT NOT NULL,
  mime TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
);
`, `
CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  summary TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX audit_logs_time ON audit_logs(created_at);

CREATE TABLE scheduled_messages (
  id TEXT PRIMARY KEY NOT NULL,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  thread_root_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  blocks_json TEXT NOT NULL DEFAULT '[]',
  send_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'sent', 'cancelled')),
  created_at INTEGER NOT NULL
);
CREATE INDEX scheduled_messages_due ON scheduled_messages(status, send_at);

CREATE TABLE message_reminders (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  note TEXT NOT NULL DEFAULT '',
  remind_at INTEGER NOT NULL,
  fired_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX message_reminders_due ON message_reminders(fired_at, remind_at);

CREATE VIRTUAL TABLE messages_fts USING fts5(
  message_id UNINDEXED,
  content,
  tokenize = 'unicode61'
);
INSERT INTO messages_fts(message_id, content) SELECT id, content FROM messages WHERE content <> '';
`, `
CREATE TABLE session_models (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bot_id TEXT NOT NULL REFERENCES bots(user_id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  thread_root_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
  scope_key TEXT NOT NULL,
  model TEXT,
  reasoning_effort TEXT,
  PRIMARY KEY (user_id, scope_key, bot_id)
);
`, `
-- A preference/read cursor created under a permission overwrite is not an invitation.
ALTER TABLE channel_members ADD COLUMN explicit_member INTEGER NOT NULL DEFAULT 1;
CREATE TABLE upload_records (
  url TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL
);
-- Legacy files have no trustworthy uploader. Keep their existing message
-- references, rather than guessing ownership from the first sender.
CREATE TABLE message_uploads (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  PRIMARY KEY(message_id, url)
);
CREATE INDEX messages_channel_latest ON messages(channel_id, created_at);
CREATE INDEX message_uploads_url ON message_uploads(url);
CREATE INDEX users_avatar ON users(avatar_url) WHERE avatar_url IS NOT NULL;
CREATE INDEX stickers_url ON stickers(url);
CREATE INDEX webhooks_avatar ON webhooks(avatar_url) WHERE avatar_url IS NOT NULL;
INSERT OR IGNORE INTO message_uploads
  SELECT m.id, b.value ->> '$.url' FROM messages m, json_each(m.blocks_json) b
  WHERE b.value ->> '$.type' IN ('attachment', 'sticker');
CREATE TRIGGER message_uploads_insert AFTER INSERT ON messages WHEN NEW.blocks_json <> '[]' BEGIN
  INSERT OR IGNORE INTO message_uploads
    SELECT NEW.id, b.value ->> '$.url' FROM json_each(NEW.blocks_json) b
    WHERE b.value ->> '$.type' IN ('attachment', 'sticker');
END;
-- Only initial messages introduce files. Edits to tool output and deltas
-- should not reparse the entire JSON document on every flush.
CREATE TRIGGER message_uploads_update AFTER UPDATE OF blocks_json ON messages
WHEN EXISTS (SELECT 1 FROM message_uploads WHERE message_id = NEW.id) BEGIN
  DELETE FROM message_uploads WHERE message_id = NEW.id;
  INSERT OR IGNORE INTO message_uploads
    SELECT NEW.id, b.value ->> '$.url' FROM json_each(NEW.blocks_json) b
    WHERE b.value ->> '$.type' IN ('attachment', 'sticker');
END;
`]

export type Database = BetterSQLite3Database
export type OpenDatabase = { db: Database; sqlite: SQLite.Database }
type SqliteDriverFactory = (filename: string) => { sqlite: SQLite.Database; wrap: (sqlite: SQLite.Database) => Database }

const nodeRequire = createRequire(import.meta.url)
let sqliteFactory: SqliteDriverFactory = (filename: string) => {
  const BetterSqlite = nodeRequire('better-sqlite3') as typeof SQLite
  const { drizzle } = nodeRequire('drizzle-orm/better-sqlite3') as { drizzle: typeof BetterDrizzle }
  return { sqlite: new BetterSqlite(filename), wrap: (client) => drizzle(client) }
}

export function setSqliteDriver(factory: SqliteDriverFactory) {
  sqliteFactory = factory
}

// Inspect the snapshot itself, not the live database: writes may continue during export.
export function snapshotUploads(filename: string) {
  const { sqlite } = sqliteFactory(filename)
  try {
    sqlite.pragma('query_only = ON')
    return referencedUploads(sqlite)
  } finally { sqlite.close() }
}

export function referencedUploads(sqlite: SQLite.Database) {
  const rows = sqlite.prepare(`SELECT url FROM message_uploads UNION SELECT url FROM upload_records
    UNION SELECT url FROM stickers UNION SELECT avatar_url FROM users WHERE avatar_url LIKE '/uploads/%'
    UNION SELECT avatar_url FROM webhooks WHERE avatar_url LIKE '/uploads/%'`).all() as { url: string }[]
  return rows.map(row => row.url.slice(1))
}

export function maintainDatabase(sqlite: SQLite.Database, truncate = false) {
  try {
    sqlite.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now())
    sqlite.pragma(`wal_checkpoint(${truncate ? 'TRUNCATE' : 'PASSIVE'})`)
    sqlite.pragma('incremental_vacuum(64)')
    sqlite.pragma('optimize')
  } catch { /* Database may already be closed or read-only. */ }
}

// Only interrupted messages with in-flight state need a block rewrite. Never
// re-enqueue a started task: its side effects may have completed on the device.
function recoverInterruptedRuns(sqlite: SQLite.Database) {
  const rows = sqlite.prepare(`UPDATE messages SET status='error',
    error_message='服务重启中断了任务，执行结果未确认。请检查项目状态后再重试。', updated_at=?
    WHERE status='streaming' AND id NOT IN (SELECT message_id FROM queued_runs)
    RETURNING id`).all(Date.now()) as { id: string }[]
  if (!rows.length) return
  const read = sqlite.prepare('SELECT blocks_json FROM messages WHERE id=?')
  const save = sqlite.prepare('UPDATE messages SET blocks_json=? WHERE id=?')
  for (const { id } of rows) {
    const { blocks_json: raw } = read.get(id) as { blocks_json: string }
    if (raw === '[]') continue
    const blocks = JSON.parse(raw) as MessageBlock[]
    for (const block of blocks) {
      if (block.type === 'tool_call' && block.status === 'running') block.status = 'error'
      if (block.type === 'steering') {
        for (const entry of block.entries) if (entry.status === 'pending') entry.status = 'unknown'
      }
    }
    save.run(JSON.stringify(blocks.filter(block => block.type !== 'steering' || block.entries.length)), id)
  }
}

function checkCredentials(sqlite: SQLite.Database, secret: ReturnType<typeof createSecretBox>) {
  const values = sqlite.prepare(`SELECT api_key_enc AS value FROM providers WHERE api_key_enc <> ''
    UNION ALL SELECT config_enc AS value FROM im_bridges WHERE config_enc <> ''`).all() as { value: string }[]
  try {
    for (const row of values) secret.decrypt(row.value)
  } catch { throw new Error('Cannot read saved credentials. Check APP_SECRET or the original .secret file.') }
}

export function openDatabase(filename: string, secret?: ReturnType<typeof createSecretBox>, expectedVersion?: number): OpenDatabase {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true, mode: 0o700 })
  const { sqlite, wrap } = sqliteFactory(filename)
  try {
    sqlite.pragma('busy_timeout = 5000')
    sqlite.pragma('foreign_keys = ON')
    if (filename !== ':memory:' && (sqlite.pragma('user_version', { simple: true }) as number) === 0) {
      sqlite.pragma('auto_vacuum = INCREMENTAL')
    }
    sqlite.pragma('journal_mode = WAL')
    sqlite.pragma('synchronous = NORMAL')
    // Keep SQLite page cache (~8 MiB) and WAL size (~8 MiB) bounded on small servers.
    sqlite.pragma('cache_size = -8000')
    sqlite.pragma('temp_store = MEMORY')
    sqlite.pragma('journal_size_limit = 8388608')
    const currentVersion = sqlite.pragma('user_version', { simple: true }) as number
    if (expectedVersion !== undefined && currentVersion !== expectedVersion) throw new Error('备份清单与数据库版本不一致。')
    if (currentVersion > migrations.length) throw new Error('Database schema is newer than this server')
    const needsMigration = currentVersion < migrations.length
    if (needsMigration) sqlite.pragma('foreign_keys = OFF')
    try {
      sqlite.transaction(() => {
        const version = sqlite.pragma('user_version', { simple: true }) as number
        if (version > migrations.length) throw new Error('Database schema is newer than this server')
        migrations.slice(version).forEach(migration => sqlite.exec(migration))
        sqlite.pragma(`user_version = ${migrations.length}`)
        if (secret) checkCredentials(sqlite, secret)
        if (needsMigration && (sqlite.pragma('foreign_key_check') as unknown[]).length) {
          throw new Error('Database foreign key check failed during migration')
        }
        recoverInterruptedRuns(sqlite)
        sqlite.prepare('UPDATE bots SET runtime_meta_json=NULL WHERE runtime_meta_json IS NOT NULL').run()
        const orphan = sqlite.prepare("SELECT id, created_by, created_at FROM channels WHERE type <> 'dm' AND workspace_id IS NULL LIMIT 1").get() as { id: string; created_by: string; created_at: number } | undefined
        if (orphan) {
          const existing = sqlite.prepare('SELECT id FROM workspaces WHERE work_dir IS NULL AND host_bot_id IS NULL ORDER BY created_at LIMIT 1').get() as { id: string } | undefined
          const wsId = existing?.id ?? randomUUID()
          if (!existing) {
            sqlite.prepare("INSERT INTO workspaces (id, name, icon, color, work_dir, description, created_by, created_at) VALUES (?, '客厅', 'CH', '#1e3a34', NULL, '', ?, ?)").run(wsId, orphan.created_by, orphan.created_at)
          }
          sqlite.prepare("UPDATE channels SET workspace_id = ? WHERE type <> 'dm' AND workspace_id IS NULL").run(wsId)
        }
      }).immediate()
    } finally {
      if (needsMigration) sqlite.pragma('foreign_keys = ON')
    }
    return { sqlite, db: wrap(sqlite) }
  } catch (error) {
    sqlite.close()
    throw error
  }
}

export type UserRow = typeof users.$inferSelect
export type BotRow = typeof bots.$inferSelect
export type WorkspaceRow = typeof workspaces.$inferSelect
export type ChannelRow = typeof channels.$inferSelect
export type MessageRow = typeof messages.$inferSelect
export type ProviderRow = typeof providers.$inferSelect
export type WebhookRow = typeof webhooks.$inferSelect
export type WorkspaceMemoryRow = typeof workspaceMemories.$inferSelect
export type AutomationRow = typeof automations.$inferSelect
export type AutomationRunRow = typeof automationRuns.$inferSelect
export type PushSubscriptionRow = typeof pushSubscriptions.$inferSelect
export type UsageLogRow = typeof usageLogs.$inferSelect
export type PolicyRuleRow = typeof policyRules.$inferSelect
export type SkillRow = typeof skills.$inferSelect
export type ImBridgeRow = typeof imBridges.$inferSelect
export type RoleRow = typeof roles.$inferSelect
export type ChannelPermissionOverwriteRow = typeof channelPermissionOverwrites.$inferSelect
export type InboxItemRow = typeof inboxItems.$inferSelect
export type MessageEditRow = typeof messageEdits.$inferSelect
export type LinkPreviewRow = typeof linkPreviews.$inferSelect
export type PollRow = typeof polls.$inferSelect
export type StickerRow = typeof stickers.$inferSelect
export type AuditLogRow = typeof auditLogs.$inferSelect
export type ScheduledMessageRow = typeof scheduledMessages.$inferSelect
export type MessageReminderRow = typeof messageReminders.$inferSelect
