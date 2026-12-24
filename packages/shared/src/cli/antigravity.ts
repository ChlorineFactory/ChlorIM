import type { ToolCall } from '../domain.js'
import type { CliDriver } from './common.js'
import { conversationPrompt, object, sessionArgument, str, toolEvent } from './common.js'
import { processJson } from './process.js'

export const runAntigravity: CliDriver = async (request, cwd, env, permissionMode, model, signal, emit) => {
  const mode = { readonly: 'plan', default: 'accept-edits', auto: 'auto' }[permissionMode]
  const args = ['--output-format', 'stream-json', '--input-format', 'stream-json', '--mode', mode]
  if (request.model) args.push(`--model=${request.model}`)
  else if (model) args.push('--model', model)
  if (request.reasoning_effort) args.push('--effort', request.reasoning_effort)
  if (request.external_session_id) args.push('--conversation', sessionArgument(request.external_session_id))
  args.push('-p', '')
  const input = JSON.stringify({ event: 'user', message: { content: conversationPrompt(request) } }) + '\n'
  let session: string | undefined
  let complete = false
  let emittedText = false
  const previousTools = new Map<string, ToolCall>()
  for await (const event of processJson('agy', args, cwd, env, signal, input)) {
    const name = event.event ?? event.type
    const step = object(event.step_update ?? event.step)
    const result = object(event.result)
    session = str(result.conversation_id) || str(step.conversation_id) || str(event.conversation_id) || session
    if (name === 'result') {
      if (result.status !== 'SUCCESS' || result.error) throw new Error('Antigravity CLI reported a failed run')
      if (!emittedText && typeof result.response === 'string' && result.response) emit({ part: 'text', delta: result.response })
      complete = true
      continue
    }
    if (name !== 'step_update') continue
    const kind = str(step.step_type) ?? ''
    const thinking = str(step.thinking_delta) ?? str(step.thought_delta) ?? str(step.reasoning_delta) ??
      (/think|reason/i.test(kind) ? str(step.text_delta) : undefined)
    if (thinking) emit({ part: 'thinking', delta: thinking })
    if (kind === 'agent_response' && typeof step.text_delta === 'string' && step.text_delta) {
      emit({ part: 'text', delta: step.text_delta })
      emittedText = true
    }
    const info = object(step.tool_info ?? step.tool)
    const key = str(info.id) ?? str(step.tool_id) ?? (typeof step.step_index === 'number' ? String(step.step_index) : undefined)
    const previous = key ? previousTools.get(key) : undefined
    const toolName = str(step.tool_name) ?? str(info.name) ?? previous?.name
    if (!key || !toolName) continue
    const state = String(step.state ?? '').toUpperCase()
    const status = /ERROR|FAIL|CANCEL|DENI/.test(state) || info.error ? 'error' : state === 'DONE' ? 'done' : 'running'
    const tool = {
      id: key, name: toolName, status, input: info.parameters ?? info.input ?? step.tool_input ?? previous?.input,
      output: info.output ?? info.error ?? step.tool_output,
    } satisfies ToolCall
    previousTools.set(key, tool)
    if (!previous || previous.status !== status || JSON.stringify(previous) !== JSON.stringify(tool)) toolEvent(emit, tool)
  }
  if (!complete) throw new Error('Antigravity CLI exited without a result event')
  return session
}
