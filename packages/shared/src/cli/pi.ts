import { randomUUID } from 'node:crypto'
import type { CliDriver } from './common.js'
import { conversationPrompt, object, str, toolEvent } from './common.js'
import { piCommands } from './pi-commands.js'
import { processJson } from './process.js'

export const runPi: CliDriver = async (request, cwd, env, permission, model, signal, emit, onReady) => {
  // Never continue the operator's interactive session or accept a session file path.
  const session = request.external_session_id ?? 'chiorim-' + randomUUID()
  if (!/^chiorim-[a-f0-9-]{36}$/.test(session)) throw new Error('Invalid Pi session ID')
  const args = ['--mode', 'rpc', '--session-id', session, '--no-approve', '--no-extensions', '--no-mcp']
  if (permission !== 'auto') args.push('--tools', 'read,grep,find,ls')
  const selected = request.model ?? model
  if (selected) args.push('--model', selected)
  if (request.reasoning_effort) args.push('--thinking', request.reasoning_effort)

  let settled = false
  let hasText = false
  let separate = false
  function output(part: 'text' | 'thinking', delta: string) {
    if (part === 'text') {
      if (separate && hasText) delta = '\n\n' + delta
      hasText = true
      separate = false
    }
    emit({ part, delta })
  }
  let failure: string | undefined
  const streamed = new Set<number>()
  const commands = piCommands(conversationPrompt(request), signal, onReady)
  try {
    for await (const event of processJson('pi', args, cwd, env, signal, commands.start)) {
      commands.consume(event)
      switch (event.type) {
        case 'agent_start': settled = false; break
        case 'message_start':
          streamed.clear()
          if (object(event.message).role === 'user') separate = true
          break
        case 'message_update': {
          const update = object(event.assistantMessageEvent)
          if (update.type !== 'text_delta' && update.type !== 'thinking_delta') break
          if (typeof update.delta === 'string' && update.delta) {
            streamed.add(Number(update.contentIndex ?? 0))
            output(update.type === 'text_delta' ? 'text' : 'thinking', update.delta)
          }
          break
        }
        case 'message_end': {
          const message = object(event.message)
          if (message.role !== 'assistant') break
          // An unsuccessful attempt may still be retried before agent_settled.
          failure = ['error', 'aborted', 'length'].includes(String(message.stopReason)) ? String(message.stopReason) : undefined
          if (!Array.isArray(message.content)) break
          for (const [index, raw] of message.content.entries()) {
            if (streamed.has(index)) continue
            const block = object(raw)
            if (block.type !== 'text' && block.type !== 'thinking') continue
            const delta = str(block[block.type])
            if (delta) output(block.type, delta)
          }
          break
        }
        case 'tool_execution_start':
        case 'tool_execution_end': {
          const id = str(event.toolCallId)
          const name = str(event.toolName)
          if (!id || !name) break
          const start = event.type === 'tool_execution_start'
          toolEvent(emit, { id, name, status: start ? 'running' : event.isError ? 'error' : 'done',
            ...(start ? { input: event.args } : { output: object(event.result).content }) })
          break
        }
        case 'agent_settled':
          if (event.aborted) throw new Error('Pi run aborted')
          settled = true
          commands.close()
          break
      }
    }
  } finally { commands.close() }
  if (!settled) throw new Error('Pi exited before agent_settled')
  if (failure) throw new Error('Pi response ended with ' + failure)
  return session
}
