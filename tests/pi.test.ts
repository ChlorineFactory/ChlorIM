import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { OnSteerReady } from '@chiorim/shared/cli'
import { piCommands } from '../packages/shared/src/cli/pi-commands.js'
import { expect, test, vi } from 'vitest'
import type { BotWriteResponse, BridgeDevice, Delta, LocalAgentStatus, MessagePage, RunStart } from '@chiorim/shared'
import { discoverRuntimeModels } from '@chiorim/shared/runtime-models'
import { startDaemon } from '../packages/bridge/src/daemon.js'
import { agentSchema, pathsFor, saveConfig } from '../packages/bridge/src/config.js'
import { drivers } from '../packages/bridge/src/drivers.js'
import { cleanup, harness } from './support.js'

const request: RunStart = {
  type: 'run.start', run_id: 'run', message_id: 'message', channel_id: 'room', scope_key: 'channel:room',
  prompt: 'hello', context: [], channel_context: 'channel', model: 'demo/sample', reasoning_effort: 'high',
  sender: { id: 'sender', username: 'tester', display_name: 'Test' },
}

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'chiorim-pi-'))
  cleanup(() => rmSync(cwd, { recursive: true, force: true }))
  const script = `#!/usr/bin/env node
const assert = require('node:assert/strict')
const args = process.argv.slice(2)
const get = name => args[args.indexOf(name) + 1]
const send = value => console.log(JSON.stringify(value))
assert(args.includes('--no-approve') && args.includes('--no-extensions') && args.includes('--no-mcp'))
assert.equal(get('--mode'), 'rpc')
if (args.includes('--no-session')) {
  assert(args.includes('--no-session'))
  const model = { provider: 'demo', id: 'sample', name: 'Demo', reasoning: true, thinkingLevelMap: { minimal: null, xhigh: 'xhigh' } }
  require('node:readline').createInterface({input:process.stdin}).on('line', line => {
    const { type, id } = JSON.parse(line)
    send({ type: 'response', id, success: true, data: type === 'get_state' ? { model } : { models: [model] } })
  })
} else {
  assert.equal(get('--tools'), 'read,grep,find,ls')
  assert.equal(get('--model'), 'demo/sample')
  const id = get('--session-id')
  const instructions = []
  require('node:readline').createInterface({input:process.stdin}).on('line', line => {
    const command = JSON.parse(line)
    if (command.type === 'steer') {
      const { message } = JSON.parse(command.message)
      if (message === 'ignore') return
      send({ type: 'response', command: 'steer', id: command.id, success: message !== 'reject', data: { disposition: 'queued' } })
      if (message !== 'reject') instructions.push(message)
      if (message === 'finish') {
        send({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: instructions.join('|') }] } })
        send({ type: 'agent_settled' })
      }
      return
    }
    assert.equal(command.type, 'prompt')
    send({ type: 'response', command: 'prompt', id: command.id, success: true, data: { disposition: 'started' } })
    send({ type: 'agent_start' })
    const prompt = JSON.parse(command.message)
    if (prompt.message === '@pi hold') return
    if (prompt.message === 'incomplete') process.exit(0)
    if (prompt.message === 'fail') {
      send({ type: 'message_end', message: { role: 'assistant', stopReason: 'error' } })
    } else {
      send({ type: 'message_start', message: { role: 'assistant' } })
      send({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'reading' } })
      send({ type: 'tool_execution_start', toolName: 'ls', toolCallId: 't', args: { path: '.' } })
      send({ type: 'tool_execution_end', toolName: 'ls', toolCallId: 't', result: { content: [] } })
      const text = JSON.stringify({ id, context: prompt.channel_context, effort: args.includes('--thinking') ? get('--thinking') : null })
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: text } })
      send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{type:'thinking',thinking:'reading'},{type:'text',text}] } })
    }
    send({ type: 'agent_end' })
    send({ type: 'agent_settled', aborted: prompt.message === 'abort' })
  })
}
`
  writeFileSync(join(cwd, 'pi'), script, { mode: 0o755 })
  return agentSchema.parse({ cwd, env: { PATH: cwd + delimiter + process.env.PATH }, name: 'pi', driver: 'pi',
    token: 'chior_bot_' + '0'.repeat(64), permission_mode: 'readonly' })
}

test('discovers Pi models and runs the Bridge driver with isolated, resumable streamed sessions', async () => {
  const config = fixture()
  expect(await discoverRuntimeModels('pi', { cwd: config.cwd!, env: config.env })).toEqual({
    default_model: 'demo/sample', models: [{ id: 'demo/sample', label: 'Demo · demo',
      reasoning_efforts: ['off', 'low', 'medium', 'high', 'xhigh'] }],
  })
  const events: Delta[] = []
  const run = (patch: Partial<RunStart>) => drivers.pi.run({ ...request, ...patch }, config, new AbortController().signal, e => events.push(e))
  const id = await run({})
  expect(id).toMatch(/^chiorim-/)
  expect(events.map(e => e.part)).toEqual(['thinking', 'tool_start', 'tool_end', 'text'])
  expect(JSON.parse(events.at(-1)!.delta!)).toEqual({ id, context: 'channel', effort: 'high' })
  expect(await run({ external_session_id: id })).toBe(id)
  expect(JSON.parse(events.at(-1)!.delta!)).toEqual({ id, effort: 'high' })
  await expect(run({ external_session_id: '/session.jsonl' })).rejects.toThrow('Invalid Pi session')
  await expect(run({ prompt: 'fail' })).rejects.toThrow('ended with error')
  await expect(run({ prompt: 'abort' })).rejects.toThrow('aborted')
  await expect(run({ prompt: 'incomplete' })).rejects.toThrow('agent_settled')
})

test('detects Pi locally and dispatches an @pi message through the server', async () => {
  const { cwd, env } = fixture()
  const h = await harness({ localAgent: { enabled: true, allowedRoots: [cwd!], env } })
  const { token } = await h.person('owner')
  const room = await h.general(token)
  const status = await h.api<LocalAgentStatus>('GET', '/api/local-agents/status', token)
  expect(status.drivers.pi.available).toBe(true)
  const bot = await h.api<BotWriteResponse>('POST', '/api/bots', token, {
    mode: 'local', username: 'pi', display_name: 'Pi Agent', driver_hint: 'pi', model: 'demo/sample',
  }, 201)
  expect(bot.runtime_meta?.driver).toBe('pi')
  const url = '/api/channels/' + room.id + '/messages'
  await h.api('POST', url, token, { content: '@pi hello' }, 201)
  await vi.waitFor(async () => {
    const page = await h.api<MessagePage>('GET', url, token)
    const reply = page.messages.find(m => m.author_id === bot.user_id)
    expect(reply?.status).toBe('done')
    expect(JSON.parse(reply!.content).id).toMatch(/^chiorim-/)
  }, { timeout: 5000 })
})

test.each(['local', 'bridge'] as const)('accepts sender-only steering on a live %s Pi run and never replays an ID', async mode => {
  const config = fixture()
  const h = await harness({ localAgent: { enabled: true, allowedRoots: [config.cwd!], env: config.env } })
  const owner = await h.person('owner')
  const other = await h.person('other', await h.invite(owner.token))
  const room = await h.general(owner.token)
  const bot = await h.api<BotWriteResponse>('POST', '/api/bots', owner.token, {
    mode, username: 'pi', display_name: 'Pi', driver_hint: 'pi', model: 'demo/sample',
  }, 201)
  if (mode === 'bridge') {
    const paths = pathsFor(join(h.dataDir, 'bridge.yaml'))
    saveConfig(paths.config, { server: h.wsUrl, agents: [{ ...config, token: bot.bot_token!, model: 'demo/sample', allowed_users: ['owner'] }] })
    const daemon = startDaemon(paths)
    cleanup(daemon.stop)
    await vi.waitFor(async () => {
      const devices = await h.api<BridgeDevice[]>('GET', '/api/bridges', owner.token)
      expect(devices.find(device => device.bot_id === bot.user_id)?.online).toBe(true)
    })
  }
  const url = '/api/channels/' + room.id + '/messages'
  await h.api('POST', url, owner.token, { content: '@pi hold' }, 201)
  const get = async () => (await h.api<MessagePage>('GET', url, owner.token)).messages.find(m => m.author_id === bot.user_id)
  const reply = await vi.waitFor(async () => {
    const reply = await get()
    expect(reply?.blocks.some(block => block.type === 'steering')).toBe(true)
    return reply!
  }, { timeout: 5000 })
  const endpoint = '/api/messages/' + reply.id + '/steer'
  const run_id = reply.blocks.find(block => block.type === 'steering')!.run_id
  const input = { run_id, id: randomUUID(), text: 'inspect only' }
  await h.api('POST', endpoint, owner.token, { ...input, run_id: randomUUID() }, 409)
  await h.api('POST', endpoint, other.token, input, 403)
  const send = () => h.api('POST', endpoint, owner.token, input)
  expect(await Promise.all([send(), send()])).toEqual(['queued', 'queued'])
  expect(await send()).toBe('queued')
  await h.api('POST', endpoint, owner.token, { ...input, text: 'different' }, 409)
  expect(await h.api('POST', endpoint, owner.token, { run_id, id: randomUUID(), text: 'reject' })).toBe('rejected')
  expect(await h.api('POST', endpoint, owner.token, { run_id, id: randomUUID(), text: 'finish' })).toBe('queued')
  await vi.waitFor(async () => {
    const done = await get()
    expect(done?.status).toBe('done')
    expect(done?.content).toBe('inspect only|finish')
    expect(done?.blocks.find(block => block.type === 'steering')?.entries.map(item => item.status)).toEqual(['queued', 'rejected', 'queued'])
  })
  await h.api('POST', endpoint, owner.token, input, 409)
})

test('ignores stale steering acknowledgements and resolves an outstanding request on shutdown', async () => {
  vi.useFakeTimers()
  try {
    const ready = vi.fn<OnSteerReady>()
    const rpc = piCommands('hello', new AbortController().signal, ready)
    const stream = new PassThrough()
    const sent: string[] = []
    stream.on('data', chunk => sent.push(String(chunk)))
    rpc.start(stream)
    rpc.consume({ type: 'agent_start' })
    expect(ready).not.toHaveBeenCalled()
    rpc.consume({ type: 'response', command: 'prompt', id: 'initial', success: true, data: { disposition: 'started' } })
    const steer = ready.mock.calls[0][0]
    const first = { id: randomUUID(), text: '/inspect\nwith a newline' }
    const stale = steer(first)
    expect(sent).toHaveLength(2)
    expect(JSON.parse(JSON.parse(sent[1]).message)).toEqual({ message: first.text })
    await vi.advanceTimersByTimeAsync(3600)
    expect(await stale).toBe('unknown')
    const pending = steer({ id: randomUUID(), text: 'next' })
    rpc.consume({ type: 'response', id: first.id, command: 'steer', success: true, data: { disposition: 'queued' } })
    rpc.close()
    expect(await pending).toBe('unknown')
    expect(await steer(first)).toBe('rejected')
    expect(sent).toHaveLength(3)
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

test('stopping a Pi run releases its subprocess and pending steering request', async () => {
  const config = fixture()
  const controller = new AbortController()
  const ready = vi.fn<OnSteerReady>()
  const running = drivers.pi.run({ ...request, prompt: '@pi hold' }, config, controller.signal, () => {}, ready)
  try {
    await vi.waitFor(() => expect(ready).toHaveBeenCalledTimes(1), { timeout: 4000 })
    const result = ready.mock.calls[0][0]({ id: randomUUID(), text: 'ignore' })
    controller.abort()
    await expect(running).rejects.toMatchObject({ name: 'AbortError' })
    expect(await result).toBe('unknown')
  } finally { controller.abort() }
})
