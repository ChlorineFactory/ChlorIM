#!/usr/bin/env node
// Exercises the real production entry points on loopback, never an existing server.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const root = resolve(import.meta.dirname, '..')
const mode = process.argv[2]
const docker = mode === '--docker'
const bundle = mode?.startsWith('--bundle=') && mode.length > 9 ? resolve(mode.slice(9)) : null
if (process.argv.length > 3 || (mode && !docker && !bundle)) throw new Error('Expected --docker or --bundle=path')
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
if (process.env.GITHUB_REF_TYPE === 'tag') assert.equal(process.env.GITHUB_REF_NAME, 'v' + version)
for (const name of ['apps/server', 'apps/web', 'packages/bridge', 'packages/shared', 'packages/mcp']) {
  assert.equal(JSON.parse(readFileSync(join(root, name, 'package.json'), 'utf8')).version, version, name)
}
if (bundle) {
  for (const line of readFileSync(join(bundle, 'SHA256SUMS.txt'), 'utf8').trim().split('\n')) {
    const [hash, name] = line.split('  ')
    assert.equal(createHash('sha256').update(readFileSync(join(bundle, name))).digest('hex'), hash, name)
  }
}
const bind = '127.0.0.1'
const probe = createServer().listen(0, bind)
await once(probe, 'listening')
const port = probe.address().port
await new Promise(done => probe.close(done))
const origin = 'http://' + bind + ':' + port
const work = mkdtempSync(join(tmpdir(), 'chiorim-release-'))
const project = 'chiorcheck' + randomBytes(6).toString('hex')
const image = project + ':smoke'
const env = {
  PATH: process.env.PATH, HOME: work, DATA_DIR: join(work, 'data'), PORT: String(port), HOST: bind,
  NODE_ENV: 'production', LOCAL_AGENT_ENABLED: 'false', PUBLIC_UPLOADS: 'false',
  APP_SECRET: randomBytes(32).toString('hex'), COOKIE_SECURE: 'false', TRUST_PROXY: 'false',
  CORS_ORIGINS: origin, BRIDGE_PUBLIC_URL: origin.replace('http:', 'ws:'),
}
const server = bundle ? [join(bundle, 'chiorim-server')] : [process.execPath, join(root, 'apps/server/dist/index.js')]
const bridge = bundle ? [join(bundle, 'chior-bridge')] : [process.execPath, join(root, 'packages/bridge/dist/cli.js')]
const mcp = bundle ? [join(bundle, 'chior-mcp')] : [process.execPath, join(root, 'packages/mcp/dist/cli.js')]
const cli = (cmd, args = [], input) => execFileSync(cmd[0], [...cmd.slice(1), ...args], {
  cwd: work, env, input, timeout: 20_000, encoding: 'utf8',
}).trim()
const run = cmd => spawn(cmd[0], cmd.slice(1), { cwd: work, env, stdio: 'inherit' })
const empty = join(work, 'empty.env')
writeFileSync(empty, '')
function compose(...args) {
  execFileSync('docker', ['compose', '--project-name', project, '--env-file', empty, '-f', join(root, 'compose.yaml'), ...args], {
    cwd: root, stdio: 'inherit', env: { ...process.env, ...env, HOME: process.env.HOME,
      CHIORIM_IMAGE: image, BIND_ADDRESS: bind, LOCAL_ALLOWED_ROOTS: '/projects', LOCAL_DEFAULT_CWD: '', UPLOAD_MAX_BYTES: '10485760' },
  })
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  const timeout = setTimeout(() => child.kill('SIGKILL'), 10_000)
  try { assert.equal((await exited)[0], 0, 'unclean process exit') } finally { clearTimeout(timeout) }
}
async function until(check, label) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return
    await wait(150)
  }
  throw new Error(label + ' timed out')
}
let token, service, daemon
async function http(path, body, expected = 200) {
  const headers = token ? { Authorization: 'Bearer ' + token } : {}
  const form = body instanceof FormData
  if (body && !form) headers['Content-Type'] = 'application/json'
  const res = await fetch(origin + path, { headers, method: body ? 'POST' : 'GET',
    body: form ? body : JSON.stringify(body), signal: AbortSignal.timeout(30_000), redirect: 'error' })
  assert.equal(res.status, expected, path + ': HTTP ' + res.status)
  return res
}
async function start(recreate = false) {
  if (docker) compose('up', '-d', recreate ? '--force-recreate' : '--build', '--wait', '--wait-timeout', '90')
  else service = run(server)
  await until(async () => {
    if (service?.exitCode != null) throw new Error('Service exited before ready')
    const health = await http('/api/health').catch(() => null)
    if (!health) return false
    assert.equal((await health.json()).version, version)
    return true
  }, 'startup')
}
try {
  if (!docker) assert.equal(cli(server, ['--version']), version)
  assert.equal(cli(bridge, ['--version']), version)
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }
  assert.equal(JSON.parse(cli(mcp, [], JSON.stringify(init) + '\n')).result.serverInfo.version, version)
  await start()
  if (docker) compose('exec', '-T', 'chiorim', 'sh', '-ec', 'test "$(id -u)" != 0 && test -w /data')
  assert.match(await (await http('/')).text(), /<!doctype html>/i)
  assert.equal((await (await http('/api/auth/bootstrap')).json()).initialized, false)
  const health = await http('/api/health')
  assert.equal(health.headers.get('cache-control'), 'no-store')
  await health.arrayBuffer()
  const credentials = { username: 'owner', password: randomBytes(18).toString('hex') }
  token = (await (await http('/api/auth/register', { ...credentials, display_name: 'Owner' }, 201)).json()).token
  assert.equal((await (await http('/api/local-agents/status')).json()).enabled, false)
  const form = new FormData()
  form.append('file', new Blob(['release fixture'], { type: 'text/plain' }), 'check.txt')
  const file = await (await http('/api/uploads', form, 201)).json()
  const room = (await (await http('/api/channels')).json()).find(item => item.name === 'general')
  const message = await (await http('/api/channels/' + room.id + '/messages', { content: 'persist', attachments: [file] }, 201)).json()
  const bot = await (await http('/api/bots', { username: 'worker', display_name: 'Worker', mode: 'bridge', driver_hint: 'pi' }, 201)).json()
  const config = join(work, 'bridge', 'bridge.yaml')
  const args = ['--config', config]
  cli(bridge, [...args, 'add', '--url', env.BRIDGE_PUBLIC_URL, '--token', bot.bot_token, '--driver', 'pi',
    '--name', 'worker', '--cwd', work, '--allowed-roots', work, '--allowed-users', 'owner'])
  assert.equal(statSync(config).mode & 0o077, 0)
  daemon = run([...bridge, ...args, 'run'])
  const online = async () => (await (await http('/api/admin/ops/overview')).json()).devices
    .some(device => device.bot_id === bot.user_id && device.online && device.version === version)
  await until(online, 'Bridge handshake')
  assert.match(cli(bridge, [...args, 'status']), /\tconnected\t/)
  await stop(service)
  await start(true)
  await until(online, 'Bridge reconnect')
  await stop(daemon)
  assert(!existsSync(join(work, 'bridge', 'bridge.pid')))
  assert.equal((await (await http('/api/messages/' + message.id)).json()).content, 'persist')
  assert.equal(await (await http(file.url)).text(), 'release fixture')
  const archive = await http('/api/admin/system/backup', {})
  const extracted = join(work, 'extracted')
  mkdirSync(extracted)
  execFileSync('tar', ['-xzf', '-', '-C', extracted], { input: Buffer.from(await archive.arrayBuffer()) })
  assert.equal(JSON.parse(readFileSync(join(extracted, 'manifest.json'), 'utf8')).schema, 13)
  await stop(service)
  if (docker) compose('stop')
  const recovered = join(work, 'restored')
  cli(server, ['restore', extracted, recovered])
  env.DATA_DIR = recovered
  service = run(server)
  await until(async () => {
    const res = await http('/api/health').catch(() => null)
    return res && (await res.json()).version === version
  }, 'recovery')
  await (await http('/api/channels', undefined, 401)).arrayBuffer()
  token = (await (await http('/api/auth/login', credentials)).json()).token
  assert.equal(await (await http(file.url)).text(), 'release fixture')
  assert.equal((await (await http('/api/messages/' + message.id)).json()).content, 'persist')
  console.log('Release smoke OK: ' + (mode ?? 'Node') + ' v' + version + ' / web, MCP, Bridge, restart, database, uploads, restore')
} finally {
  try {
    await Promise.all([stop(daemon), stop(service)])
  } finally {
    try {
      if (docker) {
        compose('down', '--volumes', '--remove-orphans')
        try { execFileSync('docker', ['image', 'rm', image], { stdio: 'ignore' }) } catch { /* Build may have failed. */ }
      }
    } finally { rmSync(work, { force: true, recursive: true }) }
  }
}
