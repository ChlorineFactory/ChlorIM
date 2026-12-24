import { createECDH, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { expect, test, vi } from 'vitest'
import type {
  BotWriteResponse, ImBridge, Message, MessagePage, PolicyRule, Provider, PushSubscriptionInfo,
  Skill, UsageSummary,
} from '@chiorim/shared'
import { harness, socket, upstream } from './support.js'

function b64url(buf: Buffer) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

test('tracks Token usage, trips daily budget circuit breaker, enforces policy rules, and injects Skills', async () => {
  let upstreamCalls = 0
  let lastSystem = ''
  const base = await upstream((req, res) => {
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      upstreamCalls += 1
      const payload = JSON.parse(raw) as { messages?: Array<{ role: string; content: string }> }
      lastSystem = payload.messages?.find(m => m.role === 'system')?.content ?? ''
      res.setHeader('Content-Type', 'text/event-stream')
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Reviewed cleanly.' } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 2000, completion_tokens: 1000 } })}\n\n`)
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })

  const h = await harness()
  const admin = await h.person('gov_admin')
  const general = await h.general(admin.token)
  const provider = await h.api<Provider>('POST', '/api/providers', admin.token, {
    name: 'PricedLLM', type: 'openai_compat', base_url: base + '/v1', api_key: 'k', models: ['claude-3-5-sonnet'],
  }, 201)
  const bot = await h.api<BotWriteResponse>('POST', '/api/bots', admin.token, {
    mode: 'provider', username: 'gov_bot', display_name: 'Gov Bot',
    provider_id: provider.id, model: 'claude-3-5-sonnet', daily_budget_usd: 0.01,
  }, 201)

  // 1. Create a global Skill and confirm it is injected into Bot system context
  const skill = await h.api<Skill>('POST', '/api/skills', admin.token, {
    slug: 'pr-review',
    name: 'PR Review',
    description: 'Check edge cases and security',
    prompt_body: 'Review this PR carefully for security bugs.',
    scope: 'global',
  }, 201)
  expect(skill.slug).toBe('pr-review')

  await h.api<Message>('POST', `/api/channels/${general.id}/messages`, admin.token, { content: '@gov_bot review this' }, 201)
  await vi.waitFor(async () => {
    const page = await h.api<MessagePage>('GET', `/api/channels/${general.id}/messages`, admin.token)
    expect(page.messages.some(m => m.author_id === bot.user_id && m.status === 'done')).toBe(true)
  })
  expect(lastSystem).toContain('/pr-review')

  // 2. Verify usage_logs recorded exact tokens & cost (2000*3 + 1000*15)/1e6 = $0.021 > $0.01 budget!
  const usage = await h.api<UsageSummary>('GET', '/api/usage/summary?days=7', admin.token)
  expect(usage.totals.runs).toBe(1)
  expect(usage.totals.input_tokens).toBe(2000)
  expect(usage.totals.output_tokens).toBe(1000)
  expect(usage.totals.today_cost_usd).toBeGreaterThan(0.01)

  // 3. Second call must trip daily budget circuit breaker without hitting upstream!
  const callsBefore = upstreamCalls
  await h.api<Message>('POST', `/api/channels/${general.id}/messages`, admin.token, { content: '@gov_bot second try' }, 201)
  await vi.waitFor(async () => {
    const page = await h.api<MessagePage>('GET', `/api/channels/${general.id}/messages`, admin.token)
    const tripped = page.messages.find(m => m.author_id === bot.user_id && m.status === 'error')
    expect(tripped?.error_message).toContain('日预算熔断')
  })
  expect(upstreamCalls).toBe(callsBefore)

  // 4. Policy rule blocks dangerous command on Bridge bot
  const rule = await h.api<PolicyRule>('POST', '/api/policies', admin.token, {
    pattern: 'rm -rf|git push --force',
    action: 'deny',
    description: 'No destructive commands',
  }, 201)
  const bridgeBot = await h.api<BotWriteResponse>('POST', '/api/bots', admin.token, {
    mode: 'bridge', username: 'safe_agent', display_name: 'Safe Agent', driver_hint: 'codex',
  }, 201)
  const ws = socket(`${h.wsUrl}/ws/bridge`, { Authorization: `Bearer ${bridgeBot.bot_token}` })
  await once(ws, 'message')
  ws.send(JSON.stringify({ type: 'bridge.hello', hostname: 'box', driver: 'codex', cwd: '/tmp', allowed_roots: ['/tmp'] }))
  await vi.waitFor(async () => {
    const bots = await h.api<Array<{ user_id: string; online: boolean }>>('GET', '/api/bots', admin.token)
    expect(bots.find(b => b.user_id === bridgeBot.user_id)?.online).toBe(true)
  })

  await h.api<Message>('POST', `/api/channels/${general.id}/messages`, admin.token, { content: '@safe_agent please run rm -rf /tmp/demo' }, 201)
  await vi.waitFor(async () => {
    const page = await h.api<MessagePage>('GET', `/api/channels/${general.id}/messages`, admin.token)
    const blocked = page.messages.find(m => m.author_id === bridgeBot.user_id && m.status === 'error')
    expect(blocked?.error_message).toContain('权限策略拦截')
  })

  await h.api('DELETE', `/api/policies/${rule.id}`, admin.token)
  await h.api('DELETE', `/api/skills/${skill.id}`, admin.token)
})

test('delivers RFC 8291 encrypted Web Push and bridges external IM bidirectionally', async () => {
  const pushReceived: Array<{ auth: string; encoding: string; bytes: number }> = []
  const imOutbound: Array<Record<string, unknown>> = []

  const mockRemote = await upstream((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(Buffer.from(c)))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      if (req.url?.startsWith('/push/')) {
        pushReceived.push({
          auth: String(req.headers.authorization ?? ''),
          encoding: String(req.headers['content-encoding'] ?? ''),
          bytes: body.length,
        })
        res.statusCode = 201
        res.end()
        return
      }
      if (req.url === '/feishu-hook') {
        imOutbound.push(JSON.parse(body.toString('utf8')) as Record<string, unknown>)
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ code: 0 }))
        return
      }
      res.statusCode = 404
      res.end()
    })
  })

  const h = await harness()
  const admin = await h.person('push_admin')
  const code = await h.invite(admin.token)
  const bob = await h.person('bob_mobile', code)
  const general = await h.general(admin.token)

  // 1. VAPID public key + RFC 8291 Web Push subscription + delivery on offline @mention
  const vapid = await h.api<{ public_key: string; enabled: boolean }>('GET', '/api/push/vapid-key', bob.token)
  expect(vapid.enabled).toBe(true)
  expect(vapid.public_key.length).toBeGreaterThan(80)

  const ecdh = createECDH('prime256v1')
  const p256dh = b64url(ecdh.generateKeys())
  const auth = b64url(randomBytes(16))
  const sub = await h.api<PushSubscriptionInfo>('POST', '/api/push/subscribe', bob.token, {
    endpoint: `${mockRemote}/push/sub-1`,
    keys: { p256dh, auth },
  }, 201)
  expect(sub.endpoint).toContain('/push/sub-1')

  // Admin mentions offline @bob_mobile -> triggers encrypted Web Push
  await h.api<Message>('POST', `/api/channels/${general.id}/messages`, admin.token, { content: 'Hey @bob_mobile check this PR!' }, 201)
  await vi.waitFor(() => expect(pushReceived).toHaveLength(1))
  expect(pushReceived[0].encoding).toBe('aes128gcm')
  expect(pushReceived[0].auth).toMatch(/^vapid t=.+, k=/)
  expect(pushReceived[0].bytes).toBeGreaterThan(90)

  // 2. External IM Bidirectional Bridge (Feishu outbound + url_verification + inbound callback)
  const bridge = await h.api<ImBridge>('POST', '/api/im-bridges', admin.token, {
    platform: 'feishu',
    name: 'Feishu Ops',
    channel_id: general.id,
    config: { webhook_url: `${mockRemote}/feishu-hook`, verify_token: 'secret-feishu-tok' },
  }, 201)
  expect(bridge.callback_path).toBe(`/api/im-bridges/${bridge.id}/inbound`)

  expect(bridge.config_summary).not.toContain('feishu-hook')
  const outboundOnly = await h.api<ImBridge>('POST', '/api/im-bridges', admin.token, {
    platform: 'feishu', name: 'Outbound only', channel_id: general.id, config: { webhook_url: mockRemote + '/out' },
  }, 201)
  expect(outboundOnly.callback_path).toBeNull()
  await h.api('POST', '/api/im-bridges/' + outboundOnly.id + '/inbound', undefined, { content: 'unverified input' }, 403)
  await h.api('DELETE', '/api/im-bridges/' + outboundOnly.id, admin.token)

  // Outbound message forwarded automatically
  await h.api<Message>('POST', `/api/channels/${general.id}/messages`, admin.token, { content: 'Release v0.8.0 deployed!' }, 201)
  await vi.waitFor(() => expect(imOutbound.length).toBeGreaterThanOrEqual(1))
  expect(JSON.stringify(imOutbound[0])).toContain('Release v0.8.0 deployed!')

  // Feishu URL verification handshake
  const verifyRes = await h.raw('POST', bridge.callback_path!, undefined, {
    type: 'url_verification', challenge: 'xyz-challenge', token: 'secret-feishu-tok',
  })
  expect(verifyRes.status).toBe(200)
  expect(await verifyRes.json()).toEqual({ challenge: 'xyz-challenge' })

  // Inbound with wrong token rejected (403)
  const badRes = await h.raw('POST', bridge.callback_path!, undefined, { content: 'hi', token: 'wrong' })
  expect(badRes.status).toBe(403)

  // Inbound with valid token creates message in ChlorIM channel
  const inRes = await h.raw('POST', bridge.callback_path!, undefined, {
    content: 'Approved from Feishu!', author_name: 'Alice', token: 'secret-feishu-tok',
  })
  expect(inRes.status).toBe(201)
  const page = await h.api<MessagePage>('GET', `/api/channels/${general.id}/messages`, admin.token)
  expect(page.messages.some(m => m.content === 'Approved from Feishu!' && m.webhook_name?.includes('[IM:feishu]'))).toBe(true)
  const hook = await h.api<{ url: string }>('POST', '/api/channels/' + general.id + '/webhooks', admin.token, { name: 'Test' }, 201)
  await h.api('PATCH', '/api/channels/' + general.id, admin.token, { archived: true })
  await h.api('POST', hook.url, undefined, { content: 'archived' }, 403)
  await h.api('POST', bridge.callback_path!, undefined, { content: 'archived', token: 'secret-feishu-tok' }, 403)
})
