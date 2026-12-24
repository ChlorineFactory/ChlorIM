import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import type { Bot, BotWriteResponse, BridgeDown, BridgeUp, Channel, Message, MessagePage, OpsOverview } from '@chiorim/shared'
import { agentSchema, pathsFor, saveConfig } from '../packages/bridge/src/config.js'
import { startDaemon } from '../packages/bridge/src/daemon.js'
import { cleanup, harness, socket } from './support.js'

type Server = Awaited<ReturnType<typeof harness>>

async function setup() {
  const h = await harness()
  const { token } = await h.person('owner')
  const bot = await h.api<BotWriteResponse>('POST', '/api/bots', token, {
    mode: 'bridge', username: 'worker', display_name: 'Worker', driver_hint: 'pi',
  }, 201)
  const dm = await h.api<Channel>('POST', '/api/channels/dm', token, { target_user_id: bot.user_id })
  const path = '/api/channels/' + dm.id + '/messages'
  const send = (content: string, reply_to_id?: string) => h.api<Message>('POST', path, token, { content, reply_to_id }, 201)
  const replies = async (server = h) => (await server.api<MessagePage>('GET', path, token)).messages
    .filter(item => item.author_id === bot.user_id).reverse()
  const device = async (server = h) => (await server.api<Bot[]>('GET', '/api/bots', token))[0]
  async function connect(server: Server = h) {
    const ws = socket(server.wsUrl + '/ws/bridge', { Authorization: 'Bearer ' + bot.bot_token })
    const frames: BridgeDown[] = []
    ws.on('message', raw => frames.push(JSON.parse(raw.toString())))
    await once(ws, 'message')
    const emit = (event: BridgeUp) => ws.send(JSON.stringify(event))
    async function hello(hostname: string) {
      emit({ type: 'bridge.hello', driver: 'pi', pi_steering: true, hostname })
      await vi.waitFor(async () => expect((await device(server)).runtime_meta?.hostname).toBe(hostname))
    }
    const starts = () => frames.filter(frame => frame.type === 'run.start')
    return { ws, emit, hello, frames, starts }
  }
  return { h, bot, token, dm, send, replies, device, connect }
}

test('only replaces a live connection on hello, dispatches waiting work once and rejects stale events', async () => {
  const { h, token, connect, send, replies, device } = await setup()
  const current = await connect()
  await current.hello('first')
  await send('working')
  await vi.waitFor(() => expect(current.starts()).toHaveLength(1))
  const running = current.starts()[0]
  const next = await connect()
  expect((await device()).runtime_meta?.hostname).toBe('first')
  current.emit({ type: 'run.delta', run_id: running.run_id, part: 'text', delta: 'partial' })
  await send('second', running.message_id)
  await send('third')
  const queued = await replies()
  expect(queued.map(item => item.status)).toEqual(['streaming', 'queued', 'queued'])
  const overview = await h.api<OpsOverview>('GET', '/api/admin/ops/overview', token)
  expect(overview.active_runs).toHaveLength(1)
  expect(overview.queued_runs).toHaveLength(2)
  const closed = once(current.ws, 'close')
  await next.hello('second')
  expect((await closed)[0]).toBe(4001)
  await vi.waitFor(() => expect(next.starts().map(item => item.prompt)).toEqual(['second']))
  expect((await replies())[0]).toMatchObject({ status: 'error', content: 'partial' })
  next.emit({ type: 'run.done', run_id: running.run_id, external_session_id: 'stale' })
  next.emit({ type: 'run.done', run_id: next.starts()[0].run_id, external_session_id: 'new-session' })
  await vi.waitFor(() => expect(next.starts().map(item => item.prompt)).toEqual(['second', 'third']))
  expect(next.starts()[1].external_session_id).toBe('new-session')
  next.emit({ type: 'run.done', run_id: next.starts()[1].run_id })
  await vi.waitFor(async () => expect((await replies()).map(item => item.status)).toEqual(['error', 'done', 'done']))
  expect(current.frames.some(frame => frame.type === 'run.input')).toBe(false)
})

test('a live SQLite snapshot recovers only work never sent; pending Pi receipts become unknown', async () => {
  const { h, token, connect, send, replies } = await setup()
  const first = await connect()
  await first.hello('original')
  await send('already sent')
  await send('not yet dispatched')
  await vi.waitFor(() => expect(first.starts()).toHaveLength(1))
  const run = first.starts()[0]
  first.emit({ type: 'run.steer.ready', run_id: run.run_id })
  await vi.waitFor(async () => expect((await replies())[0].blocks.some(block => block.type === 'steering')).toBe(true))
  const receipt = h.api('POST', '/api/messages/' + run.message_id + '/steer', token, { run_id: run.run_id, id: 'f'.repeat(32), text: 'pending' })
  await vi.waitFor(() => expect(first.frames.some(frame => frame.type === 'run.steer')).toBe(true))
  const database = join(h.dataDir, 'snapshot.db')
  await h.sqlite.backup(database)
  first.ws.terminate()
  expect(await receipt).toBe('unknown')
  const restored = await harness({ database, dataDir: h.dataDir })
  const [failed, waiting] = await replies(restored)
  expect(failed.status).toBe('error')
  expect(failed.blocks.find(block => block.type === 'steering')?.entries[0].status).toBe('unknown')
  expect(waiting.status).toBe('queued')
  const next = await connect(restored)
  await next.hello('restored')
  await vi.waitFor(() => expect(next.starts().map(run => run.prompt)).toEqual(['not yet dispatched']))
  next.emit({ type: 'run.done', run_id: next.starts()[0].run_id })
  await vi.waitFor(async () => expect((await replies(restored))[1].status).toBe('done'))
  expect(next.frames.some(frame => frame.type === 'run.steer')).toBe(false)
})

test('rechecks credentials at hello and sender access at dispatch, and clears deferred work on reset', async () => {
  const { h, token, bot, dm, send, replies, connect } = await setup()
  await send('reset me')
  await h.api('DELETE', '/api/bots/' + bot.user_id + '/sessions?channel_id=' + dm.id, token)
  expect((await replies())[0].status).toBe('aborted')
  const source = await send('delete me')
  await h.api('DELETE', '/api/messages/' + source.id, token)
  expect((await replies())[1].status).toBe('aborted')
  const guest = await h.person('guest', await h.invite(token))
  const room = await h.general(guest.token)
  const url = '/api/channels/' + room.id + '/messages'
  await h.api('POST', url, guest.token, { content: '@worker check' }, 201)
  h.sqlite.prepare('UPDATE users SET disabled=1 WHERE id=?').run(guest.user.id)
  const live = await connect()
  await live.hello('live')
  const page = await h.api<MessagePage>('GET', url, token)
  expect(page.messages.find(item => item.author_id === bot.user_id)?.status).toBe('aborted')
  expect(live.starts()).toHaveLength(0)
  const stale = await connect()
  await h.api('POST', '/api/bots/' + bot.user_id + '/rotate-token', token)
  const close = once(stale.ws, 'close')
  stale.emit({ type: 'bridge.hello', driver: 'pi', hostname: 'stale' })
  expect((await close)[0]).toBe(4001)
})

test('a replaced daemon stays paused until explicitly reloaded instead of evicting its successor', async () => {
  const { h, bot, device, connect } = await setup()
  const paths = pathsFor(join(h.dataDir, 'bridge.yaml'))
  saveConfig(paths.config, { server: h.wsUrl, agents: [agentSchema.parse({
    name: 'worker', cwd: h.dataDir, token: bot.bot_token, driver: 'pi',
  })] })
  const daemon = startDaemon(paths)
  cleanup(daemon.stop)
  await vi.waitFor(async () => expect((await device()).online).toBe(true))
  const second = await connect()
  await second.hello('replacement')
  await vi.waitFor(() => expect(readFileSync(paths.status, 'utf8')).toContain('Another Bridge took over'))
  await new Promise(resolve => setTimeout(resolve, 650))
  expect((await device()).runtime_meta?.hostname).toBe('replacement')
  daemon.reload()
  await vi.waitFor(async () => expect((await device()).runtime_meta?.cwd).toBe(h.dataDir))
})

test('a transient broken link reconnects the daemon and never relaunches its interrupted process', async () => {
  const { h, bot } = await setup()
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  cleanup(() => new Promise<void>(resolve => {
    for (const client of server.clients) client.terminate()
    server.close(() => resolve())
  }))
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing port')
  const sessions: BridgeUp[][] = []
  server.on('connection', ws => {
    const events: BridgeUp[] = []
    sessions.push(events)
    ws.on('message', raw => {
      const event: BridgeUp = JSON.parse(raw.toString())
      events.push(event)
      if (event.type === 'bridge.hello' && sessions.length === 1) {
        ws.send(JSON.stringify({ type: 'run.start', run_id: 'job', message_id: 'reply', channel_id: 'room',
          scope_key: 'channel:room', prompt: 'run', context: [], sender: { id: 'owner', username: 'owner', display_name: 'Owner' } }))
      }
      if (event.type === 'run.delta') ws.terminate()
      if (event.type === 'bridge.hello' && sessions.length === 2) ws.send(JSON.stringify({ type: 'ping' }))
    })
    ws.send(JSON.stringify({ type: 'bridge.welcome', bot_id: bot.user_id, username: 'worker', display_name: 'Worker' }))
  })
  const paths = pathsFor(join(h.dataDir, 'bridge.yaml'))
  const program = [
    "require('node:fs').appendFileSync('starts', 'started')",
    "console.log(JSON.stringify({ type: 'text', delta: 'running' }))",
    'setInterval(() => {}, 1000)',
  ].join(';')
  saveConfig(paths.config, { server: 'ws://127.0.0.1:' + address.port, agents: [agentSchema.parse({
    name: 'worker', token: bot.bot_token, driver: 'custom', cwd: h.dataDir, command: process.execPath, args: ['-e', program],
  })] })
  const daemon = startDaemon(paths)
  cleanup(daemon.stop)
  await vi.waitFor(() => {
    expect(sessions[1]?.some(event => event.type === 'pong')).toBe(true)
    expect(JSON.parse(readFileSync(paths.status, 'utf8')).agents[0]).toMatchObject({ connected: true, active_tasks: 0 })
  }, { timeout: 5000 })
  expect(sessions[0].some(event => event.type === 'run.delta')).toBe(true)
  expect(sessions[1].some(event => event.type.startsWith('run.'))).toBe(false)
  expect(readFileSync(join(h.dataDir, 'starts'), 'utf8')).toBe('started')
})
