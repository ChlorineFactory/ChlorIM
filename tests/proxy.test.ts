import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request as upstreamRequest } from 'node:http'
import type { IncomingMessage } from 'node:http'
import { createServer, request } from 'node:https'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { WebSocket } from 'ws'
import { publicUrl } from '../apps/server/src/origin.js'
import { cleanup, harness, socket } from './support.js'

test('untrusted proxy headers cannot authorize HTTP, WebSocket or change the Bridge endpoint', async () => {
  const h = await harness({ corsOrigins: [] })
  const { token } = await h.person('admin')
  const forwarded = { 'X-Forwarded-Host': 'other.invalid', 'X-Forwarded-Proto': 'https' }
  const foreign = { ...forwarded, Origin: 'https://other.invalid' }
  const denied = await h.raw('PATCH', '/api/users/me', token, { bio: 'no' }, foreign)
  expect(denied.status).toBe(403)
  expect(denied.headers.get('access-control-allow-origin')).toBeNull()
  const ws = socket(h.wsUrl + '/ws/client', { ...foreign, Cookie: 'chior_session=' + token })
  expect(String((await once(ws, 'error'))[0])).toContain('403')
  const res = await h.raw('POST', '/api/bots', token, {
    mode: 'bridge', driver_hint: 'pi', username: 'bridge', display_name: 'Bridge',
  }, forwarded)
  expect((await res.json() as { connect_command: string }).connect_command).toContain(h.wsUrl)
  expect(publicUrl('https://example.com/', 'CORS_ORIGINS')).toBe('https://example.com')
  for (const value of ['*', 'ws://user@localhost', 'https://wrong', 'ws://host/?token=secret']) {
    expect(() => publicUrl(value, 'BRIDGE_PUBLIC_URL')).toThrow('BRIDGE_PUBLIC_URL')
  }
})

test('HTTPS termination preserves secure cookies, CORS, WSS upgrades, and external connect commands', async () => {
  const h = await harness({ secureCookies: true, trustProxy: true, corsOrigins: [] })
  const dir = mkdtempSync(join(tmpdir(), 'chiorim-tls-'))
  cleanup(() => rmSync(dir, { force: true, recursive: true }))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', 'key.pem', '-out', 'cert.pem'], { cwd: dir, stdio: 'pipe' })
  const cert = readFileSync(join(dir, 'cert.pem'))
  const upstream = new URL(h.url)
  const proxy = createServer({ cert, key: readFileSync(join(dir, 'key.pem')) }, (req, res) => {
    const http = upstreamRequest(h.url + req.url, {
      method: req.method, headers: { ...req.headers, host: upstream.host, 'x-forwarded-host': req.headers.host, 'x-forwarded-proto': 'https' },
    }, reply => {
      res.writeHead(reply.statusCode!, reply.headers)
      reply.pipe(res)
    })
    http.on('error', () => res.destroy())
    req.pipe(http)
  })
  proxy.on('upgrade', (req, client, head) => {
    const peer = connect(Number(upstream.port), upstream.hostname, () => {
      const headers = Object.entries(req.headers).filter(([name]) => name !== 'host' && !name.startsWith('x-forwarded-'))
      peer.write(['GET /ws/client HTTP/1.1', 'Host: ' + upstream.host, 'X-Forwarded-Host: ' + req.headers.host,
        'X-Forwarded-Proto: https', ...headers.map(([key, value]) => key + ': ' + value), '', ''].join('\r\n'))
      if (head.length) peer.write(head)
      client.pipe(peer).pipe(client)
    })
    peer.on('error', () => client.destroy())
    client.on('error', () => peer.destroy())
    client.on('close', () => peer.destroy())
  })
  cleanup(() => { proxy.close(); proxy.closeAllConnections() })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  const address = proxy.address()
  if (!address || typeof address === 'string') throw new Error('Missing proxy address')
  const origin = 'https://127.0.0.1:' + address.port
  function send(path: string, body: object, cookie = '', method = 'POST') {
    return new Promise<IncomingMessage>((resolve, reject) => {
      const req = request(origin + path, { method, ca: cert, agent: false, headers: {
        Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Access-Control-Request-Method': 'PUT',
      } }, resolve)
      req.on('error', reject)
      req.end(method === 'OPTIONS' ? undefined : JSON.stringify(body))
    })
  }
  const preflight = await send('/api/channels', {}, '', 'OPTIONS')
  expect(preflight.statusCode).toBe(204)
  expect(preflight.headers['access-control-allow-methods']).toContain('PUT')
  preflight.resume()
  const auth = await send('/api/auth/register', { username: 'owner', display_name: 'Owner', password: 'fixture-password' })
  expect(auth.statusCode).toBe(201)
  expect(auth.headers['access-control-allow-origin']).toBe(origin)
  const header = auth.headers['set-cookie']![0]
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax']) expect(header).toContain(flag)
  auth.resume()
  const cookie = header.split(';')[0]
  const bot = await send('/api/bots', { username: 'pi', display_name: 'Pi', mode: 'bridge', driver_hint: 'pi' }, cookie)
  let data = ''
  for await (const chunk of bot) data += chunk
  expect(bot.statusCode).toBe(201)
  const endpoint = origin.replace('https:', 'wss:')
  expect(JSON.parse(data).connect_command).toContain(endpoint)
  const ws = new WebSocket(endpoint + '/ws/client', { ca: cert, origin, headers: { Cookie: cookie } })
  cleanup(() => ws.terminate())
  expect(JSON.parse(String((await once(ws, 'message'))[0])).type).toBe('ready')
  ws.close()
  await once(ws, 'close')
}, 12_000)
