import type { ToolCall } from '../domain.js'
import type { CliDriver } from './common.js'
import { conversationPrompt, object, sessionArgument, str, toolEvent } from './common.js'
import { processJson } from './process.js'

export const runClaude: CliDriver = async (request, cwd, env, permissionMode, model, signal, emit) => {
  const permission = { readonly: 'plan', default: 'default', auto: 'acceptEdits' }[permissionMode]
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-mode', permission]
  if (request.model) args.push(`--model=${request.model}`)
  else if (model) args.push('--model', model)
  if (request.reasoning_effort) args.push('--effort', request.reasoning_effort)
  if (request.external_session_id) args.push('--resume', sessionArgument(request.external_session_id))
  let session: string | undefined
  let result = false
  let emittedText = false
  let streamingMessage = false
  const tools = new Map<string, ToolCall>()
  for await (const entry of processJson('claude', args, cwd, env, signal, conversationPrompt(request))) {
    session = str(entry.session_id) ?? session
    switch (entry.type) {
      case 'stream_event': {
        const event = object(entry.event)
        if (event.type === 'message_start') streamingMessage = false
        if (event.type === 'content_block_delta') {
          const delta = object(event.delta)
          if (typeof delta.text === 'string') { emit({ part: 'text', delta: delta.text }); emittedText = true; streamingMessage = true }
          if (typeof delta.thinking === 'string') { emit({ part: 'thinking', delta: delta.thinking }); streamingMessage = true }
        }
        if (event.type === 'content_block_start') {
          const block = object(event.content_block)
          if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string' && !tools.has(block.id)) {
            const tool = { id: block.id, name: block.name, input: block.input, status: 'running' as const }
            tools.set(tool.id, tool)
            toolEvent(emit, tool)
          }
        }
        break
      }
      case 'assistant': {
        const content = object(entry.message).content
        if (!Array.isArray(content)) break
        for (const raw of content) {
          const block = object(raw)
          if (!streamingMessage && block.type === 'text' && typeof block.text === 'string') {
            emit({ part: 'text', delta: block.text }); emittedText = true
          }
          if (!streamingMessage && block.type === 'thinking' && typeof block.thinking === 'string') {
            emit({ part: 'thinking', delta: block.thinking })
          }
          if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
            const tool = { id: block.id, name: block.name, input: block.input, status: 'running' as const }
            if (!tools.has(tool.id)) toolEvent(emit, tool)
            tools.set(tool.id, tool)
          }
        }
        streamingMessage = false
        break
      }
      case 'user': {
        const content = object(entry.message).content
        if (!Array.isArray(content)) break
        for (const raw of content) {
          const block = object(raw)
          const tool = typeof block.tool_use_id === 'string' ? tools.get(block.tool_use_id) : undefined
          if (tool && block.type === 'tool_result') {
            toolEvent(emit, { ...tool, output: block.content, status: block.is_error ? 'error' : 'done' })
            tools.delete(tool.id)
          }
        }
        break
      }
      case 'result':
        if (entry.is_error || entry.subtype !== 'success') throw new Error('Claude Code reported a failed run')
        if (!emittedText && typeof entry.result === 'string') emit({ part: 'text', delta: entry.result })
        result = true
        break
    }
  }
  if (!result) throw new Error('Claude Code exited without a result event')
  return session
}
