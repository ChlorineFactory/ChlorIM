import type { PermissionMode, SteerRequest, SteerResult, ToolCall } from '../domain.js'
import type { Delta, RunStart } from '../ws.js'

export type Steer = (input: SteerRequest) => Promise<SteerResult>
export type OnSteerReady = (steer: Steer) => void

export type CliDriver = (
  request: RunStart, cwd: string | undefined, env: NodeJS.ProcessEnv, permissionMode: PermissionMode,
  model: string | null, signal: AbortSignal, emit: (delta: Delta) => void, onReady?: OnSteerReady,
) => Promise<string | undefined>

export const conversationPrompt = (request: RunStart) => JSON.stringify({
  sender: request.sender,
  channel_context: request.external_session_id ? undefined : request.channel_context,
  recent_messages: request.external_session_id ? undefined : request.context.slice(0, -1),
  message: request.prompt,
})

export const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {}
export const str = (value: unknown) => typeof value === 'string' ? value : undefined

export function toolEvent(emit: (delta: Delta) => void, tool: ToolCall) {
  emit({ part: tool.status === 'running' ? 'tool_start' : 'tool_end', tool })
}

export function sessionArgument(id: string) {
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,127}$/.test(id)) throw new Error('Invalid CLI session ID')
  return id
}
