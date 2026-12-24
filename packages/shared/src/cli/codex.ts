import type { CliDriver } from './common.js'
import { conversationPrompt, object, sessionArgument, str, toolEvent } from './common.js'
import { processJson } from './process.js'

export const runCodex: CliDriver = async (request, cwd, env, permissionMode, model, signal, emit) => {
  const sandbox = permissionMode === 'readonly' ? 'read-only' : 'workspace-write'
  const approval = permissionMode === 'auto' ? 'never' : 'on-request'
  const args = ['--ask-for-approval', approval, 'exec', '--sandbox', sandbox, '--skip-git-repo-check', '--json']
  if (model && !request.model) args.push('-m', model)
  if (request.external_session_id) args.push('resume', sessionArgument(request.external_session_id))
  if (request.model) args.push(`--model=${request.model}`)
  if (request.reasoning_effort) args.push('-c', `model_reasoning_effort="${request.reasoning_effort}"`)
  args.push('-')
  let session: string | undefined
  let done = false
  for await (const event of processJson('codex', args, cwd, env, signal, conversationPrompt(request))) {
    if (event.type === 'thread.started') session = str(event.thread_id)
    if (event.type === 'turn.failed') throw new Error('Codex reported a failed run')
    if (event.type === 'turn.completed') done = true
    if (event.type !== 'item.started' && event.type !== 'item.completed') continue
    const item = object(event.item)
    if (item.type === 'agent_message' || item.type === 'reasoning') {
      if (event.type === 'item.completed' && typeof item.text === 'string') {
        emit({ part: item.type === 'agent_message' ? 'text' : 'thinking', delta: item.text })
      }
      continue
    }
    if (typeof item.id !== 'string') continue
    const toolType = str(item.type) ?? 'tool'
    toolEvent(emit, {
      id: item.id, name: str(item.tool) ?? toolType,
      input: item.command ?? item.arguments ?? item.query ?? item.changes,
      output: item.aggregated_output ?? item.result ?? item.error,
      status: event.type === 'item.started' ? 'running' : item.status === 'failed' || item.error ? 'error' : 'done',
    })
  }
  if (!done) throw new Error('Codex exited without a turn.completed event')
  return session
}
