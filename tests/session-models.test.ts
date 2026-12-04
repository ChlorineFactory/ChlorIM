import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import type { BotWriteResponse, Message, Provider, RunStart, SessionModelOption } from '@chiorim/shared'
import { discoverRuntimeModels } from '@chiorim/shared/runtime-models'
import { pathsFor, saveConfig } from '../packages/bridge/src/config.js'
import { startDaemon } from '../packages/bridge/src/daemon.js'
import { cleanup, client, harness, upstream } from './support.js'

test('discovers models before saving and applies model and reasoning only for the selected user and conversation', async () => {
  const calls: { model: string; reasoning_effort?: string }[] = []
  const keys: (string | undefined)[] = []
  const base = await upstream(async (req, res) => {
    if (req.method === 'GET') {
      keys.push(req.headers.authorization)
      res.end(JSON.stringify({ data: [{ id: 'fixture' }, { id: 'fixture-thinking' }] }))
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    calls.push(JSON.parse(Buffer.concat(chunks).toString()))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: {"choices":[{"delta":{"content":"answer"}}]}\n\ndata: [DONE]\n\n')
  })
  const h = await harness()
  const admin = await h.person('admin')
  const member = await h.person('member', await h.invite(admin.token))
  const channel = await h.general(admin.token)
  const models = ['fixture', 'fixture-thinking']
  const draft = { type: 'openai_compat', base_url: `${base}/v1`, api_key: 'draft-key' }
  const probe = '/api/providers/discover'
  await h.api('POST', probe, member.token, draft, 403)
  expect(await h.api('POST', probe, admin.token, draft)).toEqual({ ok: true, models })
  expect(await h.api('GET', '/api/providers', admin.token)).toEqual([])
  const provider = await h.api<Provider>('POST', '/api/providers', admin.token, { name: 'Fixture', ...draft, models }, 201)
  await h.api('POST', probe, admin.token, { type: draft.type, base_url: draft.base_url + '/', provider_id: provider.id })
  await h.api('POST', probe, admin.token, { type: draft.type, base_url: `${base}/other`, provider_id: provider.id })
  expect(keys).toEqual(['Bearer draft-key', 'Bearer draft-key', undefined])

  const bot = await h.api<BotWriteResponse>('POST', '/api/bots', admin.token, {
    username: 'agent', display_name: 'Agent', mode: 'provider', provider_id: provider.id, model: 'fixture', channel_ids: [channel.id],
  }, 201)
  const url = `/api/channels/${channel.id}/session-models`
  const preference = { model: 'fixture-thinking', reasoning_effort: 'high' }
  await h.api('PUT', `${url}/${bot.user_id}`, member.token, { ...preference, model: 'unlisted' }, 400)
  expect(await h.api('PUT', `${url}/${bot.user_id}`, member.token, preference)).toMatchObject({ selection: preference })
  expect(await h.api<SessionModelOption[]>('GET', url, member.token)).toEqual([expect.objectContaining({ selection: preference, models })])
  expect(await h.api('GET', url, admin.token)).toEqual([expect.objectContaining({ selection: { model: null, reasoning_effort: null } })])
  const messages = `/api/channels/${channel.id}/messages`
  async function send(token: string, payload: { content: string; thread_root_id?: string }, index: number) {
    const row = await h.api<Message>('POST', messages, token, payload, 201)
    await vi.waitFor(() => expect(calls).toHaveLength(index))
    return row
  }

  const root = await send(member.token, { content: '@agent first turn' }, 1)
  expect(calls[0]).toMatchObject(preference)
  await send(member.token, { content: '@agent in thread', thread_root_id: root.id }, 2)
  expect(calls[1]).toMatchObject({ model: 'fixture' })
  expect(calls[1].reasoning_effort).toBeUndefined()
  await send(admin.token, { content: '@agent other account' }, 3)
  expect(calls[2]).toMatchObject({ model: 'fixture' })
  expect(calls[2].reasoning_effort).toBeUndefined()

  const live = client(h.wsUrl, member.token)
  await vi.waitFor(() => expect(live.events[0]?.type).toBe('ready'))
  live.ws.send(JSON.stringify({ type: 'message.send', channel_id: channel.id, content: '@agent websocket', client_nonce: 'websocket-model' }))
  await vi.waitFor(() => expect(calls).toHaveLength(4))
  expect(calls[3]).toMatchObject(preference)

  await h.api('PUT', `${url}/${bot.user_id}`, member.token, { model: null, reasoning_effort: null })
  await send(member.token, { content: '@agent after reset' }, 5)
  expect(calls[4].model).toBe('fixture')
  expect(calls[4].reasoning_effort).toBeUndefined()
})

test('lists device models and rejects unavailable options before sending the selection through Bridge', async () => {
  const h = await harness()
  const admin = await h.person('admin')
  const channel = await h.general(admin.token)
  const bot = await h.api<BotWriteResponse>('POST', '/api/bots', admin.token, {
    username: 'harness', display_name: 'Harness', mode: 'bridge', driver_hint: 'custom', channel_ids: [channel.id],
  }, 201)
  const url = `/api/channels/${channel.id}/session-models`
  const update = (model: string, reasoning_effort: string, status = 200) =>
    h.api('PUT', `${url}/${bot.user_id}`, admin.token, { model, reasoning_effort }, status)
  await update('vendor/model:new', 'xhigh', 409)
  const script = join(h.dataDir, 'fixture.mjs')
  writeFileSync(script, `
    const chunks = []
    for await (const chunk of process.stdin) chunks.push(chunk)
    const request = JSON.parse(Buffer.concat(chunks).toString())
    console.log(JSON.stringify({ type: 'text', delta: JSON.stringify(request) }))
    console.log(JSON.stringify({ type: 'done', external_session_id: 'fixture-session' }))
  `)
  const paths = pathsFor(join(h.dataDir, 'bridge.yaml'))
  saveConfig(paths.config, { server: h.wsUrl, agents: [{
    name: 'harness', token: bot.bot_token!, driver: 'custom', cwd: h.dataDir,
    permission_mode: 'readonly', allowed_users: ['admin'], env: {}, command: process.execPath, args: [script],
    model: 'vendor/model:new', models: [
      { id: 'vendor/model:new', label: 'Device Model', reasoning_efforts: ['xhigh'] },
      { id: 'vendor/other', label: 'Other Device Model', reasoning_efforts: ['low'] },
    ],
  }] })
  const daemon = startDaemon(paths)
  cleanup(daemon.stop)
  await vi.waitFor(async () => {
    const [option] = await h.api<SessionModelOption[]>('GET', url, admin.token)
    expect(option).toMatchObject({ catalog_status: 'unloaded', models: [] })
  })
  const [option] = await h.api<SessionModelOption[]>('GET', `${url}?bot_id=${bot.user_id}`, admin.token)
  expect(option).toMatchObject({ catalog_status: 'ready', default_model: 'vendor/model:new', models: ['vendor/model:new', 'vendor/other'],
    runtime_models: [{ id: 'vendor/model:new', reasoning_efforts: ['xhigh'] }, { id: 'vendor/other', reasoning_efforts: ['low'] }] })
  await update('vendor/missing', 'xhigh', 400)
  await update('vendor/other', 'xhigh', 400)
  const messages = `/api/channels/${channel.id}/messages`
  async function send(content: string) {
    const sent = await h.api<Message>('POST', messages, admin.token, { content: `@harness ${content}` }, 201)
    return vi.waitFor(async () => {
      const { messages: rows } = await h.api<{ messages: Message[] }>('GET', messages, admin.token)
      const reply = rows.find(row => row.author_id === bot.user_id && row.reply_to_id === sent.id)
      expect(reply?.status).toBe('done')
      return JSON.parse(reply!.content) as RunStart
    })
  }
  await update('vendor/model:new', 'xhigh')
  expect(await send('first')).toMatchObject({ model: 'vendor/model:new', reasoning_effort: 'xhigh' })
  await update('vendor/other', 'low')
  expect(await send('second')).toMatchObject({ model: 'vendor/other', reasoning_effort: 'low', external_session_id: 'fixture-session' })
})

test('queries Claude Code capabilities without sending a prompt', async () => {
  const h = await harness()
  const executable = join(h.dataDir, 'claude-fixture')
  writeFileSync(executable, `#!/usr/bin/env node
    const readline = require('node:readline')
    const assert = require('node:assert/strict')
    const lines = readline.createInterface({ input: process.stdin })
    lines.on('line', line => {
      const request = JSON.parse(line)
      assert.equal(request.type, 'control_request')
      assert.equal(request.request.subtype, 'initialize')
      console.log(JSON.stringify({ type: 'control_response', response: {
        subtype: 'success', request_id: request.request_id, response: { models: [
          { value: 'default', displayName: 'Default', supportedEffortLevels: ['low'] },
          { value: 'sonnet', displayName: 'Sonnet', supportedEffortLevels: ['medium', 'high'] },
          { value: 'haiku', displayName: 'Haiku', supportsEffort: false },
        ] },
      } }))
    })
  `, { mode: 0o700 })
  expect(await discoverRuntimeModels('claude-code', { cwd: h.dataDir, env: process.env, executable })).toEqual({
    default_model: 'default', models: [
      { id: 'default', label: 'Default', reasoning_efforts: ['low'] },
      { id: 'sonnet', label: 'Sonnet', reasoning_efforts: ['medium', 'high'] },
      { id: 'haiku', label: 'Haiku', reasoning_efforts: [] },
    ],
  })
})

test('preserves the selected Hermes HTTP provider when two providers expose the same model ID', async () => {
  const calls: unknown[] = []
  const base = await upstream(async (req, res) => {
    if (req.url === '/api/model/options?include_unconfigured=false') {
      res.end(JSON.stringify({ model: 'shared-model', provider: 'first', providers: [
        { slug: 'first', name: 'First', models: ['shared-model'] },
        { slug: 'second', name: 'Second', models: ['shared-model'], capabilities: { 'shared-model': { supported_efforts: ['high'] } } },
      ] }))
    } else if (req.url === '/v1/models') {
      res.end(JSON.stringify({ data: [{ id: 'hermes-agent' }] }))
    } else if (req.url === '/v1/chat/completions') {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk)
      calls.push(JSON.parse(Buffer.concat(chunks).toString()))
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n')
    } else res.writeHead(404).end()
  })
  const h = await harness()
  const admin = await h.person('admin')
  const channel = await h.general(admin.token)
  const bot = await h.api<BotWriteResponse>('POST', '/api/bots', admin.token, {
    username: 'hermes', display_name: 'Hermes', mode: 'bridge', driver_hint: 'hermes', channel_ids: [channel.id],
  }, 201)
  const paths = pathsFor(join(h.dataDir, 'bridge.yaml'))
  saveConfig(paths.config, { server: h.wsUrl, agents: [{
    name: 'hermes', token: bot.bot_token!, driver: 'hermes', cwd: h.dataDir, permission_mode: 'readonly',
    allowed_users: ['admin'], env: {}, args: [], endpoint: base + '/v1',
  }] })
  const daemon = startDaemon(paths)
  cleanup(daemon.stop)
  const url = `/api/channels/${channel.id}/session-models`
  const option = await vi.waitFor(async () => {
    const [result] = await h.api<SessionModelOption[]>('GET', `${url}?bot_id=${bot.user_id}`, admin.token)
    expect(result.catalog_status).toBe('ready')
    return result
  })
  const [first, second] = option.runtime_models
  expect(first.id).not.toBe(second.id)
  expect(second).toMatchObject({ label: 'shared-model · Second', reasoning_efforts: ['high'] })
  await h.api('PUT', `${url}/${bot.user_id}`, admin.token, { model: second.id, reasoning_effort: 'high' })
  await h.api('POST', `/api/channels/${channel.id}/messages`, admin.token, { content: '@hermes question' }, 201)
  await vi.waitFor(() => expect(calls).toEqual([expect.objectContaining({
    model: 'shared-model', provider: 'second', model_options: { reasoning_effort: 'high' },
  })]))
})
