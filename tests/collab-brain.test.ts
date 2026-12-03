import { expect, test, vi } from 'vitest'
import type { BotWriteResponse, Channel, Memory, Message, MessagePage, Provider, Workspace } from '@chiorim/shared'
import { createTools } from '../packages/mcp/src/tools.js'
import { harness, upstream } from './support.js'

function sseReply(res: import('node:http').ServerResponse, text: string) {
  res.setHeader('Content-Type', 'text/event-stream')
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`)
  res.write('data: [DONE]\n\n')
  res.end()
}

test('injects pinned workspace & channel memories into Agent runs and exposes MCP memory tools', async () => {
  const seenSystems: string[] = []
  const base = await upstream((req, res) => {
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      const payload = JSON.parse(raw) as { messages?: Array<{ role: string; content: string }> }
      const sys = payload.messages?.find(m => m.role === 'system')?.content ?? ''
      seenSystems.push(sys)
      sseReply(res, 'Ack with memory')
    })
  })

  const h = await harness()
  const admin = await h.person('mem_admin')
  const ws = await h.api<Workspace>('POST', '/api/workspaces', admin.token, { name: 'MemProj' }, 201)
  const channels = await h.api<Channel[]>('GET', '/api/channels', admin.token)
  const room = channels.find(c => c.workspace_id === ws.id)!

  const provider = await h.api<Provider>('POST', '/api/providers', admin.token, {
    name: 'Mock', type: 'openai_compat', base_url: base + '/v1', api_key: 'k', models: ['m1'],
  }, 201)
  const bot = await h.api<BotWriteResponse>('POST', '/api/bots', admin.token, {
    mode: 'provider', username: 'mem_bot', display_name: 'Mem Bot', provider_id: provider.id, model: 'm1',
  }, 201)

  // Workspace pinned, channel pinned, and unpinned memories
  await h.api<Memory>('POST', '/api/memories', admin.token, {
    workspace_id: ws.id, title: 'DB Rule', content: 'Always use SQLite WAL mode', tags: ['db'], pinned: true,
  }, 201)
  await h.api<Memory>('POST', '/api/memories', admin.token, {
    channel_id: room.id, title: 'Style', content: 'Prefer concise Chinese replies', pinned: true,
  }, 201)
  const unpinned = await h.api<Memory>('POST', '/api/memories', admin.token, {
    channel_id: room.id, title: 'Draft Note', content: 'SHOULD_NOT_INJECT', pinned: false,
  }, 201)

  const listed = await h.api<Memory[]>('GET', `/api/memories?channel_id=${room.id}`, admin.token)
  expect(listed).toHaveLength(3)

  await h.api<Message>('POST', `/api/channels/${room.id}/messages`, admin.token, { content: '@mem_bot hi' }, 201)
  await vi.waitFor(async () => {
    const page = await h.api<MessagePage>('GET', `/api/channels/${room.id}/messages`, admin.token)
    expect(page.messages.some(m => m.author_id === bot.user_id && m.status === 'done')).toBe(true)
  })
  expect(seenSystems[0]).toContain('Always use SQLite WAL mode')
  expect(seenSystems[0]).toContain('Prefer concise Chinese replies')
  expect(seenSystems[0]).not.toContain('SHOULD_NOT_INJECT')

  // Verify MCP tools list_memories and save_memory using session/bot token
  const mcpBot = await h.api<BotWriteResponse>('POST', '/api/bots', admin.token, {
    mode: 'bridge', username: 'mcp_mem', display_name: 'MCP Mem', driver_hint: 'codex',
  }, 201)
  const call = createTools({ CHIORIM_URL: h.url, CHIORIM_TOKEN: mcpBot.bot_token! })
  const saved = await call('save_memory', { channel_id: room.id, title: 'From MCP', content: 'Recorded by AI' }) as { memory: Memory }
  expect(saved.memory.title).toBe('From MCP')
  const mcpList = await call('list_memories', { channel_id: room.id }) as { memories: Memory[] }
  expect(mcpList.memories.some(m => m.title === 'From MCP')).toBe(true)

  await h.api('DELETE', `/api/memories/${unpinned.id}`, admin.token)
})

test('runs /council multi-model parallel comparison, synthesizes via judge, and forks threads with inherited history', async () => {
  const requests: Array<{ model: string; userText: string }> = []
  const base = await upstream((req, res) => {
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      const payload = JSON.parse(raw) as { model: string; messages?: Array<{ role: string; content: string }> }
      const userText = payload.messages?.find(m => m.role === 'user')?.content ?? ''
      requests.push({ model: payload.model, userText })
      if (payload.model === 'model-a') sseReply(res, 'Proposal A: use PostgreSQL')
      else if (payload.model === 'model-b') sseReply(res, 'Proposal B: use SQLite WAL')
      else sseReply(res, 'Judge verdict: SQLite WAL wins for single-node')
    })
  })

  const h = await harness()
  const admin = await h.person('council_admin')
  const general = await h.general(admin.token)
  const provider = await h.api<Provider>('POST', '/api/providers', admin.token, {
    name: 'MockMulti', type: 'openai_compat', base_url: base + '/v1', api_key: 'k', models: ['model-a', 'model-b', 'model-judge'],
  }, 201)
  const botA = await h.api<BotWriteResponse>('POST', '/api/bots', admin.token, {
    mode: 'provider', username: 'alpha', display_name: 'Alpha', provider_id: provider.id, model: 'model-a',
  }, 201)
  const botB = await h.api<BotWriteResponse>('POST', '/api/bots', admin.token, {
    mode: 'provider', username: 'beta', display_name: 'Beta', provider_id: provider.id, model: 'model-b',
  }, 201)
  const judge = await h.api<BotWriteResponse>('POST', '/api/bots', admin.token, {
    mode: 'provider', username: 'judge', display_name: 'Judge', provider_id: provider.id, model: 'model-judge',
  }, 201)

  // 1. /council triggers both bots under a shared council_group_id
  await h.api('POST', `/api/channels/${general.id}/command`, admin.token, {
    command: '/council @alpha @beta pick a database',
  })
  let councilMsgs: Message[] = []
  await vi.waitFor(async () => {
    const page = await h.api<MessagePage>('GET', `/api/channels/${general.id}/messages`, admin.token)
    councilMsgs = page.messages.filter(m => Boolean(m.council_group_id) && m.status === 'done')
    expect(councilMsgs).toHaveLength(2)
  })
  const groupId = councilMsgs[0].council_group_id!
  expect(councilMsgs[1].council_group_id).toBe(groupId)
  expect(councilMsgs.map(m => m.author_id).sort()).toEqual([botA.user_id, botB.user_id].sort())

  // 2. Synthesize via judge bot
  await h.api<Message>('POST', `/api/council/${groupId}/synthesize`, admin.token, { judge_bot_id: judge.user_id }, 201)
  await vi.waitFor(async () => {
    const page = await h.api<MessagePage>('GET', `/api/channels/${general.id}/messages`, admin.token)
    expect(page.messages.some(m => m.author_id === judge.user_id && m.status === 'done')).toBe(true)
  })
  const judgeReq = requests.find(r => r.model === 'model-judge')
  expect(judgeReq?.userText).toContain('Proposal A: use PostgreSQL')
  expect(judgeReq?.userText).toContain('Proposal B: use SQLite WAL')

  // 3. Fork from an earlier message and verify the forked thread inherits history up to fork point ONLY
  const m1 = await h.api<Message>('POST', `/api/channels/${general.id}/messages`, admin.token, { content: 'CODEWORD=EMERALD_PINE' }, 201)
  await h.api<Message>('POST', `/api/channels/${general.id}/messages`, admin.token, { content: 'LATER_NOISE_999' }, 201)
  const forkedRoot = await h.api<Message>('POST', `/api/messages/${m1.id}/fork`, admin.token, { note: 'Explore alt branch' }, 201)
  expect(forkedRoot.forked_from_message_id).toBe(m1.id)

  const beforeCount = requests.length
  await h.api<Message>('POST', `/api/channels/${general.id}/messages`, admin.token, {
    content: '@alpha recall codeword',
    thread_root_id: forkedRoot.id,
  }, 201)
  await vi.waitFor(() => expect(requests.length).toBeGreaterThan(beforeCount))
  const forkReq = requests.at(-1)!
  expect(forkReq.userText).toContain('CODEWORD=EMERALD_PINE')
  expect(forkReq.userText).not.toContain('LATER_NOISE_999')
})
