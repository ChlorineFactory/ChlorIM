import { and, eq, inArray } from 'drizzle-orm'
import { idSchema, providerReasoningEfforts, sessionModelUpdateSchema } from '@chiorim/shared'
import type { RuntimeModelCatalog, SessionModelOption, SessionModelSelection } from '@chiorim/shared'
import type { App, Services } from './app.js'
import { providers, sessionModels } from './db.js'
import type { ChannelRow, Database } from './db.js'
import { body, fail, parse } from './errors.js'

export const conversationScope = (channel: string, thread?: string | null) => thread ? `thread:${thread}` : `channel:${channel}`

export function sessionModelSelection(db: Database, actor: string, bot: string, scope: string) {
  return db.select({ model: sessionModels.model, reasoning_effort: sessionModels.reasoning_effort })
    .from(sessionModels).where(and(eq(sessionModels.user_id, actor), eq(sessionModels.scope_key, scope), eq(sessionModels.bot_id, bot))).get()
}

export function runtimeSelectionAvailable(catalog: RuntimeModelCatalog, selection: SessionModelSelection) {
  const entry = catalog.models.find(item => item.id === (selection.model ?? catalog.default_model))
  return (!selection.model || Boolean(entry)) && (!selection.reasoning_effort || entry?.reasoning_efforts.includes(selection.reasoning_effort) === true)
}

const defaultSelection: SessionModelSelection = { model: null, reasoning_effort: null }

export function registerSessionModels(app: App, { db, chat, realtime, permissions, localRunner }: Services) {
  async function options(room: ChannelRow, actor: string, scope: string, botId?: string, loadCatalog = Boolean(botId)): Promise<SessionModelOption[]> {
    const entries = chat.memberBots(room.id).filter(({ user }) => !user.disabled && (!botId || user.id === botId))
    const providerIds = [...new Set(entries.flatMap(({ bot }) => bot.provider_id ? [bot.provider_id] : []))]
    const services = new Map(providerIds.length ? db.select({ id: providers.id, type: providers.type, models: providers.models_json })
      .from(providers).where(inArray(providers.id, providerIds)).all().map(row => [row.id, row]) : [])
    const selections = new Map(db.select().from(sessionModels)
      .where(and(eq(sessionModels.user_id, actor), eq(sessionModels.scope_key, scope))).all().map(row => [row.bot_id, row]))
    return Promise.all(entries.map(async ({ bot, user }): Promise<SessionModelOption> => {
      const provider = bot.provider_id ? services.get(bot.provider_id) : undefined
      const isProvider = bot.mode === 'provider'
      const runtime = isProvider ? undefined : realtime.runtime(user.id)
      const driver = isProvider ? null : runtime?.driver ?? bot.driver_hint ?? (bot.mode === 'local' ? 'codex' : null)
      const saved = selections.get(user.id)
      let status: SessionModelOption['catalog_status'] = isProvider ? (provider ? 'ready' : 'unavailable')
        : !runtime ? 'offline' : !runtime.session_model_options ? 'unsupported' : 'unloaded'
      let catalog: RuntimeModelCatalog | null = null
      if (status === 'unloaded' && loadCatalog) {
        const workDir = chat.effectiveWorkDir(room)
        catalog = bot.mode === 'local' ? await localRunner.listModels(bot, workDir) : await realtime.listBridgeModels(user.id, workDir)
        status = catalog ? 'ready' : 'unavailable'
      }
      const runtimeModels = catalog ? [...new Map(catalog.models.map(model => [model.id, model])).values()] : []
      return {
        bot_id: user.id, display_name: user.display_name, username: user.username,
        default_model: (bot.mode === 'bridge' ? null : bot.model) ?? catalog?.default_model ?? null,
        models: isProvider ? [...new Set([...(provider?.models ?? []), ...(bot.model ? [bot.model] : [])])] : runtimeModels.map(model => model.id),
        provider_type: isProvider ? provider?.type ?? null : null, driver,
        runtime_models: runtimeModels, catalog_status: status,
        selection: saved ? { model: saved.model, reasoning_effort: saved.reasoning_effort } : defaultSelection,
      }
    }))
  }

  app.get('/api/channels/:id/session-models', async c => {
    const actor = c.get('user')
    const room = chat.access(c.req.param('id'), actor.id)
    permissions.requirePerm(actor.id, room, 'trigger_bots')
    const query = c.req.query('thread_root_id')
    const thread = query === undefined ? undefined : parse(idSchema, query)
    const target = c.req.query('bot_id')
    const botId = target === undefined ? undefined : parse(idSchema, target)
    chat.root(room.id, thread)
    return c.json(await options(room, actor.id, conversationScope(room.id, thread), botId))
  })

  app.put('/api/channels/:id/session-models/:botId', async c => {
    const { thread_root_id, ...selection } = await body(c, sessionModelUpdateSchema)
    const actor = c.get('user')
    const room = chat.access(c.req.param('id'), actor.id)
    permissions.requirePerm(actor.id, room, 'trigger_bots')
    chat.root(room.id, thread_root_id)
    const scope = conversationScope(room.id, thread_root_id)
    const [option] = await options(room, actor.id, scope, c.req.param('botId'), Boolean(selection.model || selection.reasoning_effort))
    if (!option) fail(404, 'BOT_NOT_FOUND', 'No matching Bot in this channel')
    if (selection.model || selection.reasoning_effort) {
      if (option.catalog_status !== 'ready') fail(409, 'SESSION_MODEL_UNAVAILABLE', '当前无法取得运行端的模型列表。')
      const model = selection.model ?? option.default_model ?? ''
      if (selection.model && !option.models.includes(selection.model)) fail(400, 'INVALID_MODEL', '请从当前接入提供的模型列表中选择。')
      const efforts = option.provider_type ? providerReasoningEfforts(option.provider_type, model)
        : option.runtime_models.find(item => item.id === model)?.reasoning_efforts ?? []
      if (selection.reasoning_effort && !efforts.includes(selection.reasoning_effort)) {
        fail(400, 'INVALID_REASONING_EFFORT', '这个模型或运行端没有开放此思考等级。')
      }
      c.get('recheckAuth')?.()
      permissions.requirePerm(actor.id, chat.access(room.id, actor.id), 'trigger_bots')
      chat.root(room.id, thread_root_id)
      if (!chat.memberBots(room.id).some(({ user }) => user.id === option.bot_id && !user.disabled)) {
        fail(404, 'BOT_NOT_FOUND', 'No matching Bot in this channel')
      }
      db.insert(sessionModels).values({
        user_id: actor.id, bot_id: option.bot_id, channel_id: room.id, thread_root_id: thread_root_id ?? null, scope_key: scope, ...selection,
      }).onConflictDoUpdate({ target: [sessionModels.user_id, sessionModels.scope_key, sessionModels.bot_id], set: selection }).run()
    } else {
      db.delete(sessionModels).where(and(eq(sessionModels.user_id, actor.id), eq(sessionModels.scope_key, scope),
        eq(sessionModels.bot_id, option.bot_id))).run()
    }
    return c.json({ ...option, selection })
  })
}
