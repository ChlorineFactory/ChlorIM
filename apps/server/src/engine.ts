import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { messageMentions, providerReasoningEfforts } from '@chiorim/shared'
import type { BridgeUp, Delta, Message, MessageBlock, PromptBlock, RunStart, SteerSubmission, ToolCall, User } from '@chiorim/shared'
import type { Steer } from '@chiorim/shared/cli'
import { RunSteering } from './run-steering.js'
import { MAX_BOT_HOPS, publicUser } from './chat.js'
import type { createChat } from './chat.js'
import { bots, botSessions, channels, messages, providers, queuedRuns, users } from './db.js'
import type { BotRow, ChannelRow, Database, MessageRow } from './db.js'
import { fail } from './errors.js'
import { estimateTokens } from './governance.js'
import type { GovernanceService } from './governance.js'
import type { InboxService } from './inbox.js'
import type { LocalRunner } from './local-runner.js'
import { buildMemoryContext } from './memory.js'
import type { OpsLog } from './ops.js'
import type { PermissionService } from './permissions.js'
import { providerError, runProvider } from './providers.js'
import type { PushService } from './push.js'
import { writeSocket } from './realtime.js'
import type { BridgeConnection, createRealtime } from './realtime.js'
import type { createSecretBox } from './security.js'
import { conversationScope, runtimeSelectionAvailable, sessionModelSelection } from './session-models.js'
import { visionImages } from './vision.js'

export { MAX_BOT_HOPS } from './chat.js'
const BRIDGE_LOST = '设备连接中断，执行结果未确认。请检查项目状态后再决定是否重试。'
const IDLE_TIMEOUT = 5 * 60_000
const MAX_TOTAL_DURATION = 30 * 60_000
const MAX_OUTPUT = 4_000_000

function agentPrompt(content: string, blocks: MessageBlock[]) {
  const parts = content ? [content] : []
  const names = blocks.flatMap(block => block.type === 'attachment' ? [block.name] : [])
  if (names.length) parts.push('[Attachments: ' + names.join(', ') + ']')
  for (const block of blocks) {
    if (block.type !== 'code_quote') continue
    // Quote the exact snapshot the sender reviewed, never reopen a user-supplied path.
    const location = block.rel_path + '#L' + block.start_line + (block.end_line > block.start_line ? '-L' + block.end_line : '')
    parts.push('[Code quote: ' + location + ']\n' + block.snippet + '\n[/Code quote]')
  }
  return parts.join('\n')
}

type Run = {
  request: RunStart
  botId: string
  channelId: string
  workspaceId: string | null
  triggerMessageId: string
  controller: AbortController
  bridge?: BridgeConnection
  steering?: RunSteering
  timer?: NodeJS.Timeout
  startedAt: number
  flush?: NodeJS.Timeout
  content: string
  blocks: MessageBlock[]
  size: number
  history: MessageRow[]
  hops: number
  model: string | null
  remote: boolean
  checkRuntimeModel: boolean
  promptChars: number
  inputTokens: number
  outputTokens: number
}

export function createEngine(
  db: Database,
  chat: ReturnType<typeof createChat>,
  realtime: ReturnType<typeof createRealtime>,
  secret: ReturnType<typeof createSecretBox>,
  dataDir: string,
  localRunner?: LocalRunner,
  opsLog?: OpsLog,
  governance?: GovernanceService,
  push?: PushService,
  permissions?: PermissionService,
  inbox?: InboxService,
) {
  let externalNotifier: ((message: Message) => void) | undefined
  const active = new Map<string, Run>()
  const byRunId = new Map<string, Run>()
  const queues = new Map<string, Run[]>()
  let closed = false
  const queueKey = (run: Run) => `${run.botId}/${run.request.scope_key}`

  function publishChannelActivity(channelId: string) {
    const botRows = new Map(
      db.select({ id: users.id, name: users.display_name }).from(users).where(eq(users.kind, 'bot')).all().map(u => [u.id, u.name]),
    )
    const grouped = new Map<string, { bot_id: string; bot_name: string; triggered_by: string; queued: number }>()
    for (const run of active.values()) {
      if (run.channelId !== channelId) continue
      const existing = grouped.get(run.botId)
      if (!existing) {
        grouped.set(run.botId, {
          bot_id: run.botId,
          bot_name: botRows.get(run.botId) ?? 'Bot',
          triggered_by: run.request.sender.display_name,
          queued: 0,
        })
      } else {
        existing.queued += 1
      }
    }
    for (const row of db.select({ bot: queuedRuns.bot_id, count: sql<number>`count(*)` }).from(queuedRuns)
      .where(eq(queuedRuns.channel_id, channelId)).groupBy(queuedRuns.bot_id).all()) {
      const run = grouped.get(row.bot)
      if (run) run.queued += row.count
    }
    realtime.publish({ type: 'channel.activity', channel_id: channelId, runs: [...grouped.values()] }, channelId)
  }

  function persist(run: Run, status?: 'done' | 'aborted' | 'error', error?: string) {
    if (run.flush) clearTimeout(run.flush)
    run.flush = undefined
    return db.update(messages).set({
      content: run.content, blocks_json: run.blocks, updated_at: Date.now(),
      ...(status ? { status, error_message: error ?? null } : {}),
    }).where(eq(messages.id, run.request.message_id)).returning().get()
  }

  function finish(run: Run, status: 'done' | 'aborted' | 'error', error?: string, external?: string) {
    if (active.get(run.request.message_id) !== run) return
    active.delete(run.request.message_id)
    if (run.steering) {
      run.steering.close()
      const { entries } = run.steering.block
      if (!entries.length) run.blocks = run.blocks.filter(block => block.type !== 'steering')
      for (const entry of entries) if (entry.status === 'queued') run.promptChars += entry.text.length
    }
    byRunId.delete(run.request.run_id)
    if (run.timer) clearTimeout(run.timer)
    if (run.flush) clearTimeout(run.flush)
    if (status !== 'done') {
      run.controller.abort()
      if (run.bridge) writeSocket(run.bridge.ws, { type: 'run.abort', run_id: run.request.run_id })
    }
    run.blocks = run.blocks.map(block => block.type === 'tool_call' && block.status === 'running'
      ? { ...block, status: status === 'done' ? 'done' : 'error' } : block)
    const row = db.transaction(tx => {
      const updated = persist(run, status, error)
      if (updated && status === 'done' && external) {
        const values = { bot_id: run.botId, scope_key: run.request.scope_key, external_session_id: external, updated_at: Date.now() }
        tx.insert(botSessions).values(values).onConflictDoUpdate({
          target: [botSessions.bot_id, botSessions.scope_key], set: { external_session_id: external, updated_at: values.updated_at },
        }).run()
      }
      return updated
    })
    const key = queueKey(run)
    const queue = queues.get(key)
    const head = queue?.[0] === run
    if (queue) queue.splice(queue.indexOf(run), 1)
    if (queue && !queue.length) queues.delete(key)
    publishChannelActivity(run.channelId)
    if (row) {
      const dto = chat.dto(row)
      realtime.publish({ type: 'message.updated', message: dto }, row.channel_id)
      const durationMs = Math.max(0, Date.now() - run.startedAt)
      if (governance && (status === 'done' || run.content.length > 0 || run.outputTokens > 0)) {
        const inTok = run.inputTokens || estimateTokens('x'.repeat(run.promptChars))
        const outTok = run.outputTokens || estimateTokens(run.content)
        governance.recordUsage({
          botId: run.botId,
          channelId: run.channelId,
          messageId: row.id,
          model: run.model,
          inputTokens: inTok,
          outputTokens: outTok,
          durationMs,
        })
      }
      if (status === 'error') {
        opsLog?.log('error', 'run', `Bot run failed: ${error || 'unknown error'}`, { bot_id: run.botId, channel_id: run.channelId, message_id: row.id })
      }
      if (status === 'done') {
        externalNotifier?.(dto)
        if (push) {
          const humans = chat.visibleMembers(run.channelId).filter(uid => uid !== run.botId)
          if (humans.length && (durationMs >= 2000 || dto.content.includes('@'))) {
            push.notifyUsers(humans, {
              title: `${dto.author.display_name} 已完成回复`,
              body: dto.content.slice(0, 140) || '任务已完成',
              url: `/?channel=${encodeURIComponent(run.channelId)}&message=${encodeURIComponent(row.id)}`,
              tag: `chlorim-msg-${row.id}`,
            })
          }
        }
        // Auto-complete board card when its assigned Bot finishes executing inside the card's Thread.
        if (run.request.thread_root_id) {
          const rootCard = db.select().from(messages).where(eq(messages.id, run.request.thread_root_id)).get()
          if (rootCard && rootCard.board_status === 'open' && rootCard.assignee_bot_id === run.botId) {
            const doneCard = db.update(messages).set({ board_status: 'done', board_stage: 'done', updated_at: Date.now() })
              .where(eq(messages.id, rootCard.id)).returning().get()
            if (doneCard) realtime.publish({ type: 'message.updated', message: chat.dto(doneCard) }, doneCard.channel_id)
          }
        }
        trigger(row)
      }
    }
    if (head && queue?.length && !closed) queueMicrotask(() => start(queue[0]))
    else if (head && run.remote && !closed) queueMicrotask(() => drainQueued(run.botId, run.request))
  }

  function armIdleTimer(run: Run) {
    if (run.timer) clearTimeout(run.timer)
    const remaining = MAX_TOTAL_DURATION - (Date.now() - run.startedAt)
    if (remaining <= 0) return finish(run, 'error', '任务超过 30 分钟，已停止。')
    run.timer = setTimeout(() => finish(run, 'error', remaining <= IDLE_TIMEOUT
      ? '任务超过 30 分钟，已停止。' : '超过 5 分钟未收到输出，已停止。'), Math.min(IDLE_TIMEOUT, remaining))
  }

  function applyDelta(run: Run, event: Delta) {
    if (active.get(run.request.message_id) !== run) return
    armIdleTimer(run)
    if (run.controller.signal.aborted) return
    const { part, tool, delta } = event
    const prompt = event.prompt ? { ...event.prompt, responder_id: run.request.sender.id } : undefined
    run.size += (delta?.length ?? 0) + (tool ? JSON.stringify(tool).length : 0) + (prompt ? JSON.stringify(prompt).length : 0)
    if (run.size > MAX_OUTPUT) {
      finish(run, 'error', 'Bot output exceeded the limit')
      return
    }
    if (part === 'text') run.content += delta ?? ''
    if (part === 'thinking') {
      const last = run.blocks.at(-1)
      if (last?.type === 'thinking') last.text += delta ?? ''
      else run.blocks.push({ type: 'thinking', text: delta ?? '' })
    }
    if (tool && (part === 'tool_start' || part === 'tool_end')) {
      if (part === 'tool_start' && governance) {
        const inspectText = `${tool.name} ${typeof tool.input === 'string' ? tool.input : JSON.stringify(tool.input ?? '')}`
        const decision = governance.evaluatePolicy(run.workspaceId, run.channelId, inspectText)
        if (decision.action === 'deny') {
          opsLog?.log('warn', 'run', `Policy denied tool "${tool.name}" via rule "${decision.rule?.pattern}"`, { bot_id: run.botId, channel_id: run.channelId })
          finish(run, 'error', `权限策略拦截：禁止执行匹配「${decision.rule?.pattern ?? tool.name}」的操作${decision.rule?.description ? `（${decision.rule.description}）` : ''}`)
          return
        }
      }
      const previous = run.blocks.find(block => block.type === 'tool_call' && block.id === tool.id)
      const update: ToolCall = { ...tool }
      if (previous) Object.assign(previous, update)
      else run.blocks.push({ ...update, type: 'tool_call' })
    }
    if (prompt && part === 'prompt') {
      const previous = run.blocks.find(block => block.type === 'prompt' && block.id === prompt.id)
      const update: PromptBlock = { ...prompt }
      if (previous) Object.assign(previous, update)
      else run.blocks.push({ ...update, type: 'prompt' })
      // Persist prompts immediately so refreshes preserve unresolved cards.
      const saved = persist(run)
      if (saved) {
        const dto = chat.dto(saved)
        externalNotifier?.(dto)
        const responder = db.select().from(users).where(eq(users.id, run.request.sender.id)).get()
        const room = db.select().from(channels).where(eq(channels.id, run.channelId)).get()
        const access = room && permissions?.resolveChannelPermissions(run.request.sender.id, room)
        if (room && responder?.kind === 'human' && !responder.disabled && access?.has('view_channel')
          && access.has('send_messages') && access.has('trigger_bots')) {
          inbox?.addItem({ userId: responder.id, kind: 'approval', channelId: room.id, messageId: saved.id,
            actorId: run.botId, excerpt: '⚠️ ' + prompt.title })
          push?.notifyUsers([responder.id], {
            title: `⚠️ 需要确认：${prompt.title.slice(0, 60)}`,
            body: prompt.description?.slice(0, 120) || 'Agent 正在等待你的审批或选择',
            url: `/?channel=${encodeURIComponent(run.channelId)}&message=${encodeURIComponent(saved.id)}`,
            tag: `chlorim-prompt-${prompt.id}`,
            urgent: true,
          })
        }
      }
    }
    realtime.publish({
      type: 'message.delta', channel_id: run.channelId, thread_root_id: run.request.thread_root_id,
      message_id: run.request.message_id, part, delta, tool, prompt,
    }, run.channelId)
    run.flush ??= setTimeout(() => {
      if (active.get(run.request.message_id) === run) persist(run)
    }, 200)
  }

  function enableSteering(run: Run, send: Steer) {
    if (active.get(run.request.message_id) !== run || run.steering) return
    function publish() {
      const row = persist(run)
      if (row) realtime.publish({ type: 'message.updated', message: chat.dto(row) }, run.channelId)
    }
    run.steering = new RunSteering(run.request.run_id, run.request.sender.id, send, publish)
    run.blocks.push(run.steering.block)
    publish()
  }

  function steer(actor: User, messageId: string, { run_id, ...input }: SteerSubmission) {
    const row = chat.messageRow(messageId)
    const room = chat.access(row.channel_id, actor.id)
    permissions?.requirePerm(actor.id, room, 'send_messages')
    permissions?.requirePerm(actor.id, room, 'trigger_bots')
    const run = active.get(messageId)
    if (!run?.steering || run.request.run_id !== run_id || room.archived_at) fail(409, 'STEER_UNAVAILABLE', '任务未就绪或已经结束。')
    if (actor.kind !== 'human' || actor.id !== run.request.sender.id) fail(403, 'FORBIDDEN', '只有任务发起人可以追加指令。')
    if (governance?.evaluatePolicy(run.workspaceId, run.channelId, input.text).action === 'deny') {
      fail(403, 'STEER_DENIED', '追加指令被频道命令策略拒绝。')
    }
    return run.steering.submit(input)
  }

  function canReceiveInput(run: Run) {
    const runtime = run.bridge?.runtime
    if (!runtime || runtime.driver === 'pi') return false
    // Older Hermes adapters did not advertise this capability. The Node
    // daemon's CLI drivers cannot consume run.input, even for quote replies.
    return runtime.interactive_input ?? ((runtime.driver === 'hermes' && runtime.session_model_options === undefined)
      || run.blocks.some(block => block.type === 'prompt' && !block.resolved_value))
  }

  function deliverRunInput(run: Run, actor: User, value: string, promptId?: string, label?: string) {
    if (!run.bridge || !canReceiveInput(run)) fail(409, 'NOT_INTERACTIVE', 'This active run cannot receive interactive input')
    if (actor.kind !== 'human' || actor.id !== run.request.sender.id) fail(403, 'FORBIDDEN', '只有任务发起人可以回应。')
    const targetPrompt = [...run.blocks].reverse().find((block): block is PromptBlock & { type: 'prompt' } =>
      block.type === 'prompt' && !block.resolved_value && (!promptId || block.id === promptId))
    if (promptId && !targetPrompt) fail(409, 'PROMPT_EXPIRED', '问题已处理或已过期。')
    if (!value.trim() || value.length > (targetPrompt ? 4000 : 60_000)) fail(400, 'INVALID_INPUT', '请输入有效的回复。')
    if (governance?.evaluatePolicy(run.workspaceId, run.channelId, value).action === 'deny') {
      fail(403, 'INPUT_DENIED', '回复被频道命令策略拒绝。')
    }
    armIdleTimer(run)
    if (run.controller.signal.aborted) fail(409, 'RUN_NOT_ACTIVE', '任务已结束。')
    if (!writeSocket(run.bridge.ws, {
      type: 'run.input', run_id: run.request.run_id, prompt_id: targetPrompt?.id, content: value,
      sender: { id: actor.id, username: actor.username, display_name: actor.display_name },
    })) fail(503, 'DEVICE_OFFLINE', BRIDGE_LOST)
    if (targetPrompt) {
      const matched = targetPrompt.options.find(opt => opt.value === value || opt.label === value)
      targetPrompt.resolved_value = value
      targetPrompt.resolved_label = matched?.label ?? label
      targetPrompt.resolved_by = actor.display_name
      const updated = persist(run)
      if (updated) realtime.publish({ type: 'message.updated', message: chat.dto(updated) }, run.channelId)
    }
    return chat.dto(chat.messageRow(run.request.message_id))
  }

  function respond(actor: User, messageId: string, input: { prompt_id?: string; value: string; label?: string }) {
    const row = chat.messageRow(messageId)
    const room = chat.access(row.channel_id, actor.id)
    permissions?.requirePerm(actor.id, room, 'send_messages')
    permissions?.requirePerm(actor.id, room, 'trigger_bots')
    const run = active.get(messageId)
    if (!run || !run.bridge) fail(409, 'RUN_NOT_ACTIVE', 'This prompt is no longer active')
    return deliverRunInput(run, actor, input.value, input.prompt_id, input.label)
  }

  async function stream(run: Run, bot: typeof bots.$inferSelect) {
    try {
      const provider = bot.provider_id ? db.select().from(providers).where(eq(providers.id, bot.provider_id)).get() : undefined
      if (!provider || !(run.request.model ?? bot.model)) return finish(run, 'error', 'A provider and model are required')
      const signal = run.controller.signal
      const images = await visionImages(dataDir, run.history, signal)
      // Release large history/context buffers once handed off to the upstream stream.
      run.history = []
      const context = run.request.context
      run.request.context = []
      signal.throwIfAborted()
      for await (const delta of runProvider(provider, secret.decrypt(provider.api_key_enc), bot, context,
        run.request.scope_key, signal, run.request.channel_context, images, usage => {
          run.inputTokens = usage.input_tokens
          run.outputTokens = usage.output_tokens
        }, run.request)) applyDelta(run, delta)
      finish(run, 'done')
    } catch (error) {
      finish(run, 'error', providerError(error))
    }
  }

  async function runLocal(run: Run, bot: BotRow) {
    try {
      if (!localRunner?.enabled) return finish(run, 'error', 'Local agent execution is disabled on this server')
      if (!await validateRuntimeModel(run, bot)) return
      const session = db.select().from(botSessions).where(and(
        eq(botSessions.bot_id, run.botId), eq(botSessions.scope_key, run.request.scope_key),
      )).get()
      const payload = { ...run.request, external_session_id: session?.external_session_id }
      run.history = []
      run.request.context = []
      const external = await localRunner.run(bot, payload, run.controller.signal, delta => {
        run.controller.signal.throwIfAborted()
        applyDelta(run, delta)
      }, {
        CHIORIM_TRIGGER_MESSAGE_ID: run.triggerMessageId,
        ...(run.workspaceId ? { CHIORIM_WORKSPACE_ID: run.workspaceId } : {}),
      }, send => enableSteering(run, send))
      finish(run, 'done', undefined, external)
    } catch (error) {
      if (!run.controller.signal.aborted) {
        finish(run, 'error', ((error instanceof Error ? error.message : '') || 'Local agent execution failed').slice(0, 4000))
      }
    }
  }

  async function validateRuntimeModel(run: Run, bot: BotRow) {
    if (!run.checkRuntimeModel) return true
    const catalog = bot.mode === 'local' ? await localRunner?.listModels(bot, run.request.work_dir)
      : await realtime.listBridgeModels(bot.user_id, run.request.work_dir)
    if (run.controller.signal.aborted) return false
    if (catalog && runtimeSelectionAvailable({ ...catalog, default_model: bot.mode === 'local' ? bot.model ?? catalog.default_model : catalog.default_model }, {
      model: run.request.model ?? null, reasoning_effort: run.request.reasoning_effort ?? null,
    })) {
      if (bot.mode === 'bridge' && realtime.runtime(bot.user_id)?.driver === 'hermes') {
        const route = catalog.models.find(item => item.id === run.request.model)?.route
        if (route) {
          run.request.model = route.model
          run.request.model_provider = route.provider
          run.model = route.model
        }
      }
      return true
    }
    finish(run, 'error', '会话选用的模型或思考等级当前不可用，请重新选择或恢复默认。')
    return false
  }

  async function runBridge(run: Run, bot: BotRow, bridge: BridgeConnection) {
    if (run.checkRuntimeModel && !await validateRuntimeModel(run, bot)) return
    if (realtime.bridges.get(run.botId) !== bridge) return finish(run, 'error', BRIDGE_LOST)
    const session = db.select().from(botSessions).where(and(
      eq(botSessions.bot_id, run.botId), eq(botSessions.scope_key, run.request.scope_key),
    )).get()
    run.bridge = bridge
    const payload = { ...run.request, external_session_id: session?.external_session_id,
      pi_steering: bridge.runtime?.driver === 'pi' && bridge.runtime.pi_steering || undefined }
    run.history = []
    run.request.context = []
    if (!writeSocket(bridge.ws, payload)) finish(run, 'error', BRIDGE_LOST)
  }

  function start(run?: Run) {
    if (!run || closed || run.timer || active.get(run.request.message_id) !== run) return
    const target = chat.memberBots(run.channelId).find(({ user }) => user.id === run.botId && !user.disabled)
    if (!target) return finish(run, 'error', 'Bot is disabled or no longer in this channel')
    const { bot } = target
    if (governance) {
      const budget = governance.checkBudget(bot.user_id, bot.daily_budget_usd)
      if (!budget.ok) {
        opsLog?.log('warn', 'run', budget.reason, { bot_id: bot.user_id, channel_id: run.channelId })
        return finish(run, 'error', budget.reason)
      }
      if (bot.mode !== 'provider') {
        const policy = governance.evaluatePolicy(run.workspaceId, run.channelId, run.request.prompt)
        if (policy.action === 'deny') {
          opsLog?.log('warn', 'run', `Policy denied prompt via rule "${policy.rule?.pattern}"`, { bot_id: bot.user_id, channel_id: run.channelId })
          return finish(run, 'error', `权限策略拦截：指令命中禁止规则「${policy.rule?.pattern ?? ''}」${policy.rule?.description ? `（${policy.rule.description}）` : ''}`)
        }
      }
    }
    run.startedAt = Date.now()
    armIdleTimer(run)
    if (bot.mode === 'provider') { void stream(run, bot); return }
    if (bot.mode === 'local') { void runLocal(run, bot); return }
    const bridge = realtime.bridges.get(run.botId)
    if (!bridge?.runtime) return finish(run, 'error', 'Bot is offline. Check the local chior-bridge service.')
    void runBridge(run, bot, bridge).catch(() => finish(run, 'error', BRIDGE_LOST))
  }

  function dispatch(room: ChannelRow, bot: BotRow, row: MessageRow, source: MessageRow, sender: User) {
    let history = chat.listMessages(room.id, source.thread_root_id, bot.context_limit, undefined, source.id).reverse()
    // If this thread was forked from an earlier message, inherit conversation context up through the fork point.
    if (source.thread_root_id && history.length < bot.context_limit) {
      const rootMsg = db.select().from(messages).where(eq(messages.id, source.thread_root_id)).get()
      if (rootMsg?.forked_from_message_id) {
        const origin = db.select().from(messages).where(eq(messages.id, rootMsg.forked_from_message_id)).get()
        if (origin && origin.channel_id === room.id) {
          const remaining = bot.context_limit - history.length
          const inherited = chat.listMessages(room.id, origin.thread_root_id, remaining, undefined, origin.id).reverse()
          const seen = new Set(history.map(item => item.id))
          history = [...inherited.filter(item => !seen.has(item.id)), ...history]
        }
      }
    }
    const prompt = agentPrompt(source.content, source.blocks_json)
    const context = history.map(entry => {
      const { author, content, created_at } = chat.dto(entry)
      return { author_username: author.username, author_name: author.display_name, author_kind: author.kind,
        content: entry.id === source.id ? prompt : agentPrompt(content.slice(0, 60_000), entry.blocks_json.filter(block => block.type !== 'code_quote')), created_at }
    })
    const workDir = chat.effectiveWorkDir(room)
    const sharedMemory = buildMemoryContext(db, room.workspace_id, room.id)
    const skillContext = governance?.buildSkillContext(room.workspace_id) ?? ''
    const actionGuide = bot.mode === 'local'
      ? [
        `ChiorIM context: channel_id=${room.id}${room.workspace_id ? `, workspace_id=${room.workspace_id}` : ''}, trigger_message_id=${source.id}.`,
        'You can interact with ChiorIM directly using $CHIORIM_URL with header "Authorization: Bearer $CHIORIM_TOKEN":',
        '- List folder groups/channels: GET /api/workspaces, GET /api/channels',
        '- Read/save shared project memory: GET /api/memories?channel_id=..., POST /api/memories {"channel_id":"...","title":"...","content":"..."}',
        '- Create channel: POST /api/channels {"type":"public"|"private"|"board","name":"...","workspace_id":"...","topic":"...","work_dir":"..."}',
        '- Post or quote/thread reply: POST /api/channels/{channel_id}/messages {"content":"...","thread_root_id?":"...","reply_to_id?":"..."}',
        '- React with emoji: POST /api/messages/{message_id}/reactions {"emoji":"👍"}',
      ].join('\n')
      : ''
    const contextNotes = [room.system_context, sharedMemory, skillContext, workDir ? `Workspace directory: ${workDir}` : '', actionGuide].filter(Boolean).join('\n\n')
    const promptChars = contextNotes.length + context.reduce((n, c) => n + c.content.length, 0) + prompt.length
    const scope = conversationScope(room.id, row.thread_root_id)
    const selection = sender.kind === 'human' && (!permissions || permissions.has(sender.id, room, 'trigger_bots'))
      ? sessionModelSelection(db, sender.id, bot.user_id, scope) : undefined
    let model = selection?.model ?? undefined
    let effort = selection?.reasoning_effort ?? undefined
    if (bot.mode === 'provider' && (model || effort)) {
      const provider = bot.provider_id ? db.select().from(providers).where(eq(providers.id, bot.provider_id)).get() : undefined
      if (model && model !== bot.model && !provider?.models_json.includes(model)) model = undefined
      if (effort && (!provider || !providerReasoningEfforts(provider.type, model ?? bot.model ?? '').includes(effort))) effort = undefined
    }
    const run: Run = {
      request: {
        type: 'run.start', run_id: randomUUID(), message_id: row.id, channel_id: room.id, thread_root_id: row.thread_root_id,
        scope_key: scope, model, reasoning_effort: effort,
        prompt, context,
        channel_context: contextNotes || undefined,
        work_dir: workDir ?? undefined,
        sender: { id: sender.id, username: sender.username, display_name: sender.display_name },
      },
      botId: bot.user_id, channelId: room.id, workspaceId: room.workspace_id, triggerMessageId: source.id,
      controller: new AbortController(), startedAt: Date.now(), content: '', blocks: [], size: 0, history, hops: row.bot_hop_count,
      model: model ?? (bot.mode === 'bridge' ? null : bot.model) ?? bot.driver_hint ?? bot.mode,
      remote: bot.mode === 'bridge',
      checkRuntimeModel: bot.mode !== 'provider' && Boolean(selection?.model || effort),
      promptChars, inputTokens: 0, outputTokens: 0,
    }
    active.set(row.id, run)
    byRunId.set(run.request.run_id, run)
    const key = queueKey(run)
    const queue = queues.get(key)
    if (queue) queue.push(run)
    else { queues.set(key, [run]); start(run) }
    publishChannelActivity(room.id)
  }

  function trigger(source: MessageRow, selected?: ReadonlySet<string>, options?: { councilGroupId?: string }) {
    if (closed || source.bot_hop_count >= MAX_BOT_HOPS) return
    const room = chat.channelRow(source.channel_id)
    const sender = chat.dto(source).author
    if (sender.kind === 'human' && permissions && !permissions.has(sender.id, room, 'trigger_bots')) return
    const mentions = messageMentions(source.content)

    // If a human replies directly to an active streaming Bridge run (via quote-reply or while it has an unresolved interactive prompt),
    // route the message immediately as run.input instead of deadlocking behind the active run in the serial queue.
    if (!selected && sender.kind === 'human') {
      const scope = conversationScope(room.id, source.thread_root_id)
      const memberMap = new Map(chat.memberBots(room.id).map(item => [item.user.id, item]))
      const quotedRun = source.reply_to_id ? active.get(source.reply_to_id) : undefined
      let interactiveRun: Run | undefined
      if (quotedRun && quotedRun.request.sender.id === sender.id && canReceiveInput(quotedRun) && quotedRun.channelId === room.id && quotedRun.request.scope_key === scope) {
        interactiveRun = quotedRun
      } else if (!source.reply_to_id) {
        const waiting = [...active.values()].filter(run =>
          run.request.sender.id === sender.id && canReceiveInput(run) && run.channelId === room.id && run.request.scope_key === scope
          && run.blocks.some(block => block.type === 'prompt' && !block.resolved_value))
        if (waiting.length === 1) {
          const only = waiting[0]
          const botUser = memberMap.get(only.botId)?.user
          if (room.type === 'dm' || mentions.size === 0 || (botUser && mentions.has(botUser.username))) {
            interactiveRun = only
          }
        } else if (waiting.length > 1) {
          interactiveRun = waiting.find(run => {
            const botUser = memberMap.get(run.botId)?.user
            return Boolean(botUser && mentions.has(botUser.username))
          })
        }
      }
      // run.input is a short prompt response, not a place to drop a code review.
      if (interactiveRun && !source.blocks_json.some(block => block.type === 'code_quote' || block.type === 'attachment')) {
        const botUsername = memberMap.get(interactiveRun.botId)?.user.username
        const cleaned = botUsername
          ? source.content.replace(new RegExp(`^(?:@${botUsername}\\b[\\s,，:：]*)+`, 'i'), '').trim() || source.content.trim()
          : source.content.trim()
        try {
          deliverRunInput(interactiveRun, sender, cleaned)
          return
        } catch { /* Fall through to normal dispatch if bridge disconnected */ }
      }
    }

    const candidates = chat.memberBots(room.id).filter(({ bot, user }) => !user.disabled && bot.user_id !== source.author_id &&
      (selected ? selected.has(user.id) : room.type === 'dm' ||
        (bot.trigger_policy !== 'dm_only' && (bot.trigger_policy === 'always' || mentions.has(user.username)))))
    if (!candidates.length) return
    for (const { bot } of candidates) {
      const row = chat.insert({
        channel_id: room.id, thread_root_id: source.thread_root_id, author_id: bot.user_id, reply_to_id: source.id,
        status: 'streaming', bot_hop_count: source.bot_hop_count + 1,
        board_status: room.type === 'board' && !source.thread_root_id ? 'open' : null,
        council_group_id: options?.councilGroupId ?? null,
        error_message: null,
      })
      const deferred = deferBridge(bot, row, source, sender)
      chat.created(row)
      if (!deferred) dispatch(room, bot, row, source, sender)
    }
  }

  // Only not-yet-dispatched remote work can survive a restart. In particular,
  // never put a task back in this table after attempting to send run.start.
  function deferBridge(bot: BotRow, row: MessageRow, source: MessageRow, sender: User) {
    if (bot.mode !== 'bridge') return false
    const scope = conversationScope(row.channel_id, row.thread_root_id)
    if (realtime.runtime(bot.user_id) && !queues.has(bot.user_id + '/' + scope)) return false
    db.insert(queuedRuns).values({
      message_id: row.id, bot_id: bot.user_id, channel_id: row.channel_id,
      source_message_id: source.id, sender_id: sender.id, created_at: Date.now(),
    }).run()
    publishChannelActivity(row.channel_id)
    return true
  }

  function waiting(botId: string, scope?: Pick<RunStart, 'channel_id' | 'thread_root_id'>) {
    return db.select({ item: queuedRuns, thread: messages.thread_root_id }).from(queuedRuns)
      .innerJoin(messages, eq(messages.id, queuedRuns.message_id))
      .where(and(eq(queuedRuns.bot_id, botId), scope && eq(queuedRuns.channel_id, scope.channel_id),
        scope && (scope.thread_root_id ? eq(messages.thread_root_id, scope.thread_root_id) : isNull(messages.thread_root_id))))
      .orderBy(asc(queuedRuns.created_at), asc(queuedRuns.message_id))
  }

  function drainQueued(botId: string, scope?: RunStart) {
    if (closed || !realtime.runtime(botId)) return
    const query = waiting(botId, scope)
    const pending = scope ? query.limit(1).all() : query.all()
    for (const { item, thread } of pending) {
      if (queues.has(botId + '/' + conversationScope(item.channel_id, thread))) continue
      const room = db.select().from(channels).where(eq(channels.id, item.channel_id)).get()
      const target = room ? chat.memberBots(room.id).find(({ user }) => user.id === botId && !user.disabled) : undefined
      const source = db.select().from(messages).where(eq(messages.id, item.source_message_id)).get()
      const sender = db.select().from(users).where(eq(users.id, item.sender_id)).get()
      const access = room && permissions?.resolveChannelPermissions(item.sender_id, room)
      if (!room || room.archived_at || !target || !source || !sender || sender.disabled || source.channel_id !== room.id
        || (access && (!access.has('view_channel') || !access.has('send_messages') || !access.has('trigger_bots')))) {
        abortQueuedRow(item.message_id, '排队期间频道或权限发生变化，任务已取消。')
        if (scope) queueMicrotask(() => drainQueued(botId, scope))
        continue
      }
      const removed = db.delete(queuedRuns).where(eq(queuedRuns.message_id, item.message_id)).returning().get()
      if (!removed) continue
      const row = db.select().from(messages).where(eq(messages.id, item.message_id)).get()
      if (!row || row.status !== 'streaming') continue
      realtime.publish({ type: 'message.updated', message: chat.dto(row) }, room.id)
      dispatch(room, target.bot, row, source, publicUser(sender))
    }
  }

  function regenerate(actor: User, id: string) {
    if (closed) fail(503, 'SERVER_CLOSING', 'Server is closing')
    const row = chat.messageRow(id)
    const room = chat.access(row.channel_id, actor.id)
    permissions?.requirePerm(actor.id, room, 'send_messages')
    permissions?.requirePerm(actor.id, room, 'trigger_bots')
    if (row.status === 'streaming') fail(409, 'RUN_ACTIVE', 'Abort the run before regenerating this message')
    const target = chat.memberBots(room.id).find(({ user }) => user.id === row.author_id && !user.disabled)
    if (!target) fail(400, 'BOT_UNAVAILABLE', 'A Bot that is enabled and in the channel is required')
    const source = row.reply_to_id ? chat.messageInChannel(room.id, row.reply_to_id) :
      chat.listMessages(room.id, row.thread_root_id, 100, row.id, row.id).find(entry => entry.author_id !== row.author_id)
    if (!source || source.status !== 'done') fail(409, 'SOURCE_MISSING', 'An available original message is required')
    const updated = db.update(messages).set({ content: '', blocks_json: [], error_message: null,
      status: 'streaming', updated_at: Date.now(), reply_to_id: source.id }).where(eq(messages.id, id)).returning().get()
    const deferred = deferBridge(target.bot, updated, source, actor)
    const message = chat.dto(updated)
    realtime.publish({ type: 'message.updated', message }, room.id)
    if (!deferred) dispatch(room, target.bot, updated, source, actor)
    return message
  }

  function botPostHops(botId: string) {
    let hops = 1
    for (const run of active.values()) if (run.botId === botId && run.timer) hops = Math.max(hops, run.hops)
    return hops
  }

  function resetSessions(botId: string, scopes?: string[]) {
    const scopeKeys = scopes ? new Set(scopes) : undefined
    for (const run of [...active.values()]) {
      if (run.botId === botId && (!scopeKeys || scopeKeys.has(run.request.scope_key))) finish(run, 'aborted')
    }
    for (const { item, thread } of waiting(botId).all()) {
      if (!scopeKeys || scopeKeys.has(conversationScope(item.channel_id, thread))) abortQueuedRow(item.message_id)
    }
    return db.delete(botSessions).where(and(eq(botSessions.bot_id, botId),
      scopes ? inArray(botSessions.scope_key, scopes) : undefined)).run().changes
  }

  function bridgeEvent(connection: BridgeConnection, event: BridgeUp) {
    if (!('run_id' in event)) return
    const run = byRunId.get(event.run_id)
    if (!run || run.bridge !== connection) return
    if (event.type === 'run.steer.ready' && connection.runtime?.driver === 'pi' && connection.runtime.pi_steering) {
      enableSteering(run, input => realtime.steerBridge(run.botId, connection, event.run_id, input))
    }
    if (event.type === 'run.delta') applyDelta(run, event)
    if (event.type === 'run.done') finish(run, 'done', undefined, event.external_session_id)
    if (event.type === 'run.error') finish(run, 'error', event.error)
  }

  function disconnect(connection: BridgeConnection) {
    for (const run of [...active.values()]) if (run.bridge === connection) finish(run, 'error', BRIDGE_LOST)
  }

  function abortQueuedRow(messageId: string, reason?: string) {
    const removed = db.delete(queuedRuns).where(eq(queuedRuns.message_id, messageId)).returning().get()
    if (!removed) return false
    const updated = db.update(messages).set({ status: 'aborted', error_message: reason ?? null, updated_at: Date.now() })
      .where(eq(messages.id, messageId)).returning().get()
    if (updated) realtime.publish({ type: 'message.updated', message: chat.dto(updated) }, updated.channel_id)
    publishChannelActivity(removed.channel_id)
    return true
  }

  function abort(userId: string, isAdmin: boolean, messageId: string) {
    const message = chat.messageRow(messageId)
    chat.access(message.channel_id, userId)
    const run = active.get(messageId)
    if (run) {
      const bot = db.select().from(bots).where(eq(bots.user_id, run.botId)).get()
      if (!isAdmin && userId !== run.request.sender.id && userId !== bot?.owner_id) {
        fail(403, 'FORBIDDEN', 'Only the sender, bot owner or an administrator can abort this run')
      }
      finish(run, 'aborted')
      return
    }
    const queued = db.select().from(queuedRuns).where(eq(queuedRuns.message_id, messageId)).get()
    if (!queued) return
    const bot = db.select().from(bots).where(eq(bots.user_id, queued.bot_id)).get()
    if (!isAdmin && userId !== queued.sender_id && userId !== bot?.owner_id) {
      fail(403, 'FORBIDDEN', 'Only the sender, bot owner or an administrator can abort this run')
    }
    abortQueuedRow(messageId)
  }

  function cancelMessages(ids: Set<string>) {
    // Deleting a source cascades to queued_runs but not to its reply bubble.
    // Resolve those bubbles before the FK removes the queue entries.
    const sources = [...ids]
    for (let i = 0; i < sources.length; i += 500) {
      const linked = db.select({ id: queuedRuns.message_id }).from(queuedRuns)
        .where(inArray(queuedRuns.source_message_id, sources.slice(i, i + 500))).all()
      for (const item of linked) if (!ids.has(item.id)) abortQueuedRow(item.id, '原消息已删除，任务已取消。')
    }
    for (const id of ids) {
      const run = active.get(id)
      if (run) finish(run, 'aborted')
      else abortQueuedRow(id)
    }
  }

  function cancelBot(id: string, channelId?: string) {
    for (const run of [...active.values()]) {
      if (run.botId === id && (!channelId || run.channelId === channelId)) finish(run, 'aborted')
    }
    const queued = db.select({ message_id: queuedRuns.message_id }).from(queuedRuns)
      .where(and(eq(queuedRuns.bot_id, id), channelId ? eq(queuedRuns.channel_id, channelId) : undefined)).all()
    for (const item of queued) abortQueuedRow(item.message_id)
  }

  function assignBoardTask(card: MessageRow, botId: string, actor: User) {
    let target = chat.memberBots(card.channel_id).find(({ user }) => user.id === botId && !user.disabled)
    if (!target) {
      const candidate = db.select({ bot: bots, user: users }).from(bots)
        .innerJoin(users, eq(bots.user_id, users.id))
        .where(and(eq(bots.user_id, botId), eq(users.disabled, false)))
        .get()
      if (!candidate) fail(400, 'BOT_UNAVAILABLE', 'Assigned Bot does not exist or is disabled')
      chat.addMembers(card.channel_id, [botId])
      chat.notifyChannel(card.channel_id)
      target = candidate
    }
    const prompt = `@${target.user.username} 请处理以下任务卡片并在完成后给出总结：\n\n${card.content}`
    const { row } = chat.send(actor, card.channel_id, { content: prompt, thread_root_id: card.id })
    trigger(row, new Set([botId]))
  }

  function activeRuns() {
    return [...active.values()].map(run => ({
      run_id: run.request.run_id,
      message_id: run.request.message_id,
      channel_id: run.channelId,
      bot_id: run.botId,
      started_at: run.startedAt,
    }))
  }

  function close() {
    closed = true
    for (const run of [...active.values()]) finish(run, 'aborted')
  }

  function setExternalNotifier(fn: (message: Message) => void) {
    externalNotifier = fn
  }

  return {
    trigger, drainQueued, regenerate, respond, steer, botPostHops, resetSessions, bridgeEvent, disconnect,
    abort, cancelMessages, cancelBot, assignBoardTask, activeRuns, setExternalNotifier, close,
  }
}
