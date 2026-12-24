import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { deltaSchema, readSse } from '@chiorim/shared'
import type { Delta, LocalDriverName, RunStart } from '@chiorim/shared'
import type { AgentConfig } from './config.js'
import { type OnSteerReady, childEnvironment, cliDrivers, conversationPrompt, processJson, withAugmentedPath } from '@chiorim/shared/cli'

export function driverEnv(config: AgentConfig) {
  const env = childEnvironment(config.env)
  return config.env.PATH === undefined ? withAugmentedPath(env) : env
}

export interface AgentDriver {
  run(request: RunStart, config: AgentConfig, signal: AbortSignal, emit: (delta: Delta) => void, onReady?: OnSteerReady): Promise<string | undefined>
}

const unified = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), delta: z.string() }),
  z.object({ type: z.literal('thinking'), delta: z.string() }),
  z.object({ type: z.literal('tool_start'), tool: deltaSchema.shape.tool.unwrap() }),
  z.object({ type: z.literal('tool_end'), tool: deltaSchema.shape.tool.unwrap() }),
  z.object({ type: z.literal('done'), external_session_id: z.string().min(1).max(1024).optional() }),
  z.object({ type: z.literal('error'), error: z.string().min(1).max(4000) }),
])

async function runUnified(command: string, args: string[], request: RunStart, config: AgentConfig, signal: AbortSignal, emit: (delta: Delta) => void) {
  let done = false
  let session: string | undefined
  for await (const value of processJson(command, args, config.cwd, driverEnv(config), signal, JSON.stringify(request) + '\n')) {
    const parsed = unified.safeParse(value)
    if (!parsed.success || done) throw new Error('Invalid driver JSONL event')
    const { type, ...event } = parsed.data
    if (parsed.data.type === 'error') throw new Error(parsed.data.error)
    if (parsed.data.type === 'done') {
      session = parsed.data.external_session_id
      done = true
    } else {
      emit({ part: type as Delta['part'], ...event })
    }
  }
  if (!done) throw new Error('Driver exited without a done event')
  return session
}

const custom: AgentDriver = {
  async run(request, config, signal, emit) {
    if (!config.command) throw new Error('Custom driver needs a command in bridge.yaml')
    return runUnified(config.command, config.args, { ...request, model: request.model ?? config.model }, config, signal, emit)
  },
}

const hermes: AgentDriver = {
  async run(request, config, signal, emit) {
    const endpoint = (config.endpoint ?? 'http://127.0.0.1:8642/v1/chat/completions').replace(/\/$/, '')
    const url = endpoint.endsWith('/chat/completions') ? endpoint : endpoint + '/chat/completions'
    const response = await fetch(url, {
      method: 'POST', signal, redirect: 'error',
      headers: {
        'Content-Type': 'application/json', 'X-Hermes-Session-Id': request.scope_key,
        ...(config.api_key ? { Authorization: `Bearer ${config.api_key}` } : {}),
      },
      body: JSON.stringify({
        model: request.model ?? config.model ?? 'hermes-agent', stream: true,
        ...(request.model_provider ? { provider: request.model_provider } : {}),
        ...(request.reasoning_effort ? { model_options: { reasoning_effort: request.reasoning_effort } } : {}),
        messages: [{ role: 'user', content: conversationPrompt(request) }],
      }),
    })
    let received = false
    for await (const data of readSse(response)) {
      if (data === '[DONE]') return request.scope_key
      const value = JSON.parse(data) as {
        error?: unknown
        choices?: { delta?: { reasoning_content?: string; reasoning?: string; content?: string } }[]
      }
      if (value.error) throw new Error('Hermes reported a stream error')
      const delta = value.choices?.[0]?.delta
      const thinking = delta?.reasoning_content ?? delta?.reasoning
      if (typeof thinking === 'string' && thinking) emit({ part: 'thinking', delta: thinking })
      if (typeof delta?.content === 'string' && delta.content) emit({ part: 'text', delta: delta.content })
      received = true
    }
    if (!received) throw new Error('Hermes returned an empty stream')
    return request.scope_key
  },
}

function native(driver: LocalDriverName): AgentDriver {
  return {
    run: (request, config, signal, emit, onReady) => cliDrivers[driver](request, config.cwd, driverEnv(config),
      config.permission_mode, config.model ?? null, signal, emit, onReady),
  }
}

const antigravity: AgentDriver = {
  async run(request, config, signal, emit) {
    const python = () => runUnified('python3',
      [fileURLToPath(new URL('../runners/antigravity_runner.py', import.meta.url)), config.permission_mode],
      { ...request, model: request.model ?? config.model }, config, signal, emit)
    if (config.env.CHIOR_ANTIGRAVITY_BACKEND === 'python') return python()

    try {
      return await native('antigravity').run(request, config, signal, emit)
    } catch (error) {
      if (error instanceof Error && (error.cause as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return python()
      throw error
    }
  },
}

export const drivers: Record<AgentConfig['driver'], AgentDriver> = {
  'claude-code': native('claude-code'), codex: native('codex'), pi: native('pi'), hermes, antigravity, custom,
}
