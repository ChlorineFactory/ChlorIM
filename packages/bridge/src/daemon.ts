import { execFile, spawnSync } from 'node:child_process'
import { isDeepStrictEqual } from 'node:util'
import { appendFileSync, closeSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, statfs, statSync, writeFileSync } from 'node:fs'
import { freemem, hostname, loadavg, totalmem, uptime } from 'node:os'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { WebSocket } from 'ws'
import { bridgeDownSchema, bridgeUpSchema, CHIORIM_VERSION } from '@chiorim/shared'
import type { BridgeUp, RunStart } from '@chiorim/shared'
import { childEnvironment, type Steer } from '@chiorim/shared/cli'
import { discoverRuntimeModels } from '@chiorim/shared/runtime-models'
import { expandHome, readConfig, resolvedAgent, writePrivate } from './config.js'
import type { BridgePaths } from './config.js'
import { driverEnv, drivers } from './drivers.js'

type ResolvedAgent = ReturnType<typeof resolvedAgent>
type Status = { name: string; driver: string; cwd: string; connected: boolean; active_tasks: number; last_error?: string }
export const BRIDGE_VERSION = CHIORIM_VERSION
const CHECK_INTERVAL = 10_000
const HEARTBEAT_TIMEOUT = 60_000

function startTime(pid: number) {
  return spawnSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='], { encoding: 'utf8', env: { ...childEnvironment(), LC_ALL: 'C' } }).stdout?.trim()
}

export function daemonPid(path: string) {
  try {
    const [rawPid, started] = readFileSync(path, 'utf8').trim().split('\n')
    const pid = Number(rawPid)
    if (Number.isSafeInteger(pid) && pid > 1 && started && startTime(pid) === started) return pid
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  return undefined
}

export function reloadDaemon(path: string) {
  const pid = daemonPid(path)
  if (!pid) return false
  try { process.kill(pid, 'SIGHUP'); return true }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    return false
  }
}

function claimPid(path: string) {
  const started = startTime(process.pid)
  if (!started) throw new Error('Could not identify the Bridge process')
  const temp = `${path}.${process.pid}.new`
  try {
    writeFileSync(temp, `${process.pid}\n${started}\n`, { mode: 0o600, flag: 'wx' })
    try { linkSync(temp, path) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const previous = statSync(path)
      if (daemonPid(path)) throw new Error('A Bridge daemon is already running for this configuration directory')
      if (statSync(path).ino === previous.ino) rmSync(path)
      linkSync(temp, path)
    }
  } finally { rmSync(temp, { force: true }) }
}

function connectAgent(config: ResolvedAgent, changed: () => void, log: (message: string) => void) {
  const url = new URL(config.server)
  if (!url.pathname.endsWith('/ws/bridge')) url.pathname = url.pathname.replace(/\/$/, '') + '/ws/bridge'
  const tasks = new Map<string, { controller: AbortController; promise: Promise<unknown>; steer?: Steer }>()
  let stopped = false
  let connected = false
  let lastError: string | undefined
  let socket: WebSocket | undefined
  let timer: NodeJS.Timeout | undefined
  let failures = 0
  let replaced = false
  let activity = Date.now()
  const pythonRunner = config.driver === 'antigravity' && config.env.CHIOR_ANTIGRAVITY_BACKEND === 'python'
  const providesModels = Boolean(config.models) || (config.driver !== 'custom' && !pythonRunner)

  function send(ws: WebSocket, event: BridgeUp) {
    if (socket !== ws || ws.readyState !== WebSocket.OPEN) return
    if (ws.bufferedAmount > 4_000_000) { ws.terminate(); return }
    const parsed = bridgeUpSchema.safeParse(event)
    if (!parsed.success) throw new Error('Driver emitted an invalid event')
    ws.send(JSON.stringify(parsed.data), error => { if (error) ws.terminate() })
  }

  function reportMetrics(ws: WebSocket) {
    // The working directory may live on a different volume from the daemon.
    statfs(config.cwd, (error, stats) => {
      if (stopped || socket !== ws) return
      const total = totalmem() || 1
      send(ws, {
        type: 'bridge.metrics',
        cpu_load: Math.round((loadavg()[0] ?? 0) * 100) / 100,
        mem_used_pct: Math.min(100, Math.max(0, Math.round(((total - freemem()) / total) * 1000) / 10)),
        disk_free_mb: error ? undefined : Math.max(0, Math.floor(stats.bavail * stats.bsize / 1024 ** 2)),
        active_tasks: tasks.size,
        uptime_s: Math.floor(uptime()),
      })
    })
  }

  async function listModels(ws: WebSocket, requestId: string, workDir?: string) {
    try {
      const cwd = resolveRunCwd(workDir)
      const catalog = config.models ? { default_model: config.model ?? null, models: config.models }
        : config.driver === 'custom' || pythonRunner ? null
          : await discoverRuntimeModels(config.driver, {
            cwd, env: driverEnv(config), endpoint: config.endpoint, apiKey: config.api_key,
          })
      if (catalog && config.model) catalog.default_model = config.model
      send(ws, { type: 'models.list.result', request_id: requestId, catalog })
    } catch {
      send(ws, { type: 'models.list.result', request_id: requestId, catalog: null })
    }
  }

  const SKIP_DIRS = new Set(['.git', 'node_modules', '.pnpm-store', '.svelte-kit', '__pycache__', '.DS_Store', '.Trash'])

  function effectiveRoots() {
    const raw = config.allowed_roots.length ? config.allowed_roots : [config.cwd]
    const seen = new Set<string>()
    const resolved: string[] = []
    for (const root of raw) {
      try {
        const real = realpathSync(expandHome(root))
        if (statSync(real).isDirectory() && !seen.has(real)) {
          seen.add(real)
          resolved.push(real)
        }
      } catch { /* Ignore missing roots */ }
    }
    return resolved
  }

  function isWithinRoots(targetReal: string, roots: string[]) {
    return roots.some(rootReal => {
      const rel = relative(rootReal, targetReal)
      return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
    })
  }

  function resolveRunCwd(workDir = config.cwd) {
    const candidate = expandHome(workDir)
    let targetReal: string
    try {
      if (!statSync(candidate).isDirectory()) throw new Error('not a directory')
      targetReal = realpathSync(candidate)
    } catch {
      throw new Error(`Channel work_dir "${workDir}" does not exist or is not a directory on this machine`)
    }
    const roots = effectiveRoots()
    if (!isWithinRoots(targetReal, roots)) {
      throw new Error(`Channel work_dir "${workDir}" is outside allowed_roots in bridge.yaml`)
    }
    return targetReal
  }

  function handleFsList(ws: WebSocket, request_id: string, requestedPath?: string) {
    try {
      const roots = effectiveRoots()
      if (!requestedPath?.trim()) {
        const entries = roots.map(root => ({ name: basename(root) || root, path: root, kind: 'dir' as const }))
        send(ws, { type: 'fs.list.result', request_id, path: '', parent: null, entries })
        return
      }
      const dirReal = resolveRunCwd(requestedPath)
      const rawEntries = readdirSync(dirReal, { withFileTypes: true })
      const entries: Array<{ name: string; path: string; kind: 'dir' | 'file' }> = []
      for (const item of rawEntries) {
        if (SKIP_DIRS.has(item.name) || item.name.startsWith('.')) continue
        const full = join(dirReal, item.name)
        try {
          const real = realpathSync(full)
          if (!isWithinRoots(real, roots)) continue
          if (statSync(real).isDirectory()) {
            entries.push({ name: item.name, path: real, kind: 'dir' })
          }
        } catch { /* Skip unreadable entries */ }
        if (entries.length >= 200) break
      }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      const up = dirname(dirReal)
      const parent = up !== dirReal && isWithinRoots(up, roots) ? up : (roots.length > 1 ? '' : null)
      send(ws, { type: 'fs.list.result', request_id, path: dirReal, parent, entries })
    } catch (error) {
      send(ws, {
        type: 'fs.list.result',
        request_id,
        path: requestedPath ?? '',
        parent: null,
        entries: [],
        error: error instanceof Error ? error.message : 'Failed to list directory',
      })
    }
  }

  function handleFsTree(ws: WebSocket, request_id: string, requestedPath?: string) {
    try {
      const roots = effectiveRoots()
      const dirReal = resolveRunCwd(requestedPath)
      const rawEntries = readdirSync(dirReal, { withFileTypes: true })
      const entries: Array<{ name: string; path: string; kind: 'dir' | 'file'; size?: number }> = []
      for (const item of rawEntries) {
        if (SKIP_DIRS.has(item.name)) continue
        const full = join(dirReal, item.name)
        try {
          const real = realpathSync(full)
          if (!isWithinRoots(real, roots)) continue
          const info = statSync(real)
          if (info.isDirectory()) entries.push({ name: item.name, path: real, kind: 'dir' })
          else if (info.isFile()) entries.push({ name: item.name, path: real, kind: 'file', size: info.size })
        } catch { /* Skip unreadable */ }
        if (entries.length >= 300) break
      }
      entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1))
      const up = dirname(dirReal)
      const parent = up !== dirReal && isWithinRoots(up, roots) ? up : null
      send(ws, { type: 'fs.tree.result', request_id, path: dirReal, parent, entries })
    } catch (error) {
      send(ws, {
        type: 'fs.tree.result', request_id, path: requestedPath ?? '', parent: null, entries: [],
        error: error instanceof Error ? error.message : 'Failed to list tree',
      })
    }
  }

  function handleFsRead(ws: WebSocket, request_id: string, requestedPath: string, maxBytes = 512 * 1024) {
    try {
      const roots = effectiveRoots()
      const candidate = expandHome(requestedPath)
      const fileReal = realpathSync(candidate)
      if (!isWithinRoots(fileReal, roots)) throw new Error('File is outside allowed_roots')
      const info = statSync(fileReal)
      if (!info.isFile()) throw new Error('Path is not a file')
      const limit = Math.min(info.size, Math.min(maxBytes, 512 * 1024))
      const buf = Buffer.allocUnsafe(limit)
      const fd = openSync(fileReal, 'r')
      let read = 0
      try {
        while (read < limit) {
          const n = readSync(fd, buf, read, limit - read, read)
          if (n === 0) break
          read += n
        }
      } finally { closeSync(fd) }
      const slice = buf.subarray(0, read)
      const binary = slice.subarray(0, Math.min(slice.length, 8192)).includes(0)
      send(ws, {
        type: 'fs.read.result', request_id, path: fileReal, size: info.size,
        truncated: info.size > limit, binary, content: binary ? '' : slice.toString('utf8'),
      })
    } catch (error) {
      send(ws, {
        type: 'fs.read.result', request_id, path: requestedPath, size: 0, truncated: false, binary: false, content: '',
        error: error instanceof Error ? error.message : 'Failed to read file',
      })
    }
  }

  function handleGitExec(ws: WebSocket, request_id: string, cwd: string, op: 'status' | 'diff', filePath?: string, staged?: boolean) {
    let dirReal: string
    try { dirReal = resolveRunCwd(cwd) }
    catch (error) {
      send(ws, { type: 'git.exec.result', request_id, ok: false, stdout: '', stderr: '', error: error instanceof Error ? error.message : 'Invalid cwd' })
      return
    }
    if (filePath && (filePath.includes('\0') || filePath.startsWith('-') || filePath.includes('..'))) {
      send(ws, { type: 'git.exec.result', request_id, ok: false, stdout: '', stderr: '', error: 'Invalid git file path' })
      return
    }
    const args = op === 'status'
      ? ['-c', 'status.relativePaths=false', 'status', '--porcelain=v2', '--branch', '-uall', '--', '.']
      : ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--relative', ...(staged ? ['--cached'] : []), ...(filePath ? ['--', ':(top,literal)' + filePath] : [])]
    // Keep pathspecs repo-relative across Git versions; only show the channel subtree.
    execFile('git', ['-c', 'core.quotePath=false', ...args], {
      cwd: dirReal, timeout: 10_000, maxBuffer: 2 * 1024 * 1024,
      env: { ...childEnvironment(), GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    }, (error, stdout, stderr) => {
      const reply = (channel_prefix?: string) => send(ws, {
        type: 'git.exec.result', request_id, ok: !error, channel_prefix,
        stdout: (stdout ?? '').slice(0, 2_000_000),
        stderr: (stderr ?? '').slice(0, 60_000),
      })
      if (error || op !== 'status') return reply()
      // Porcelain paths are repo-relative; file previews are channel-relative.
      execFile('git', ['rev-parse', '--show-prefix'], { cwd: dirReal, timeout: 1500, maxBuffer: 4097 }, (err, prefix) => {
        reply(err ? undefined : prefix.replace(/\r?\n$/, ''))
      })
    })
  }

  function execute(ws: WebSocket, request: RunStart) {
    if (tasks.has(request.run_id)) return
    if (!config.allowed_users.includes('*') && !config.allowed_users.includes(request.sender.username)) {
      send(ws, { type: 'run.error', run_id: request.run_id, error: 'Sender is not in this Agent’s allowed_users list' })
      return
    }
    let effectiveCwd: string
    try {
      effectiveCwd = resolveRunCwd(request.work_dir)
    } catch (error) {
      send(ws, { type: 'run.error', run_id: request.run_id, error: error instanceof Error ? error.message : 'Invalid work_dir' })
      return
    }
    const runConfig = effectiveCwd === config.cwd ? config : { ...config, cwd: effectiveCwd }
    const controller = new AbortController()
    const promise = Promise.resolve().then(async () => {
      const external_session_id = await drivers[config.driver].run(request, runConfig, controller.signal, event => {
        controller.signal.throwIfAborted()
        if (event.delta && event.delta.length > 64_000) {
          for (let offset = 0; offset < event.delta.length; offset += 64_000) {
            send(ws, { ...event, delta: event.delta.slice(offset, offset + 64_000), type: 'run.delta', run_id: request.run_id })
          }
        } else {
          send(ws, { ...event, type: 'run.delta', run_id: request.run_id })
        }
      }, steer => {
        const task = tasks.get(request.run_id)
        if (!task || !request.pi_steering || controller.signal.aborted) return
        task.steer = steer
        send(ws, { type: 'run.steer.ready', run_id: request.run_id })
      })
      if (!controller.signal.aborted) send(ws, { type: 'run.done', run_id: request.run_id, external_session_id })
    }).catch(error => {
      if (!controller.signal.aborted) send(ws, { type: 'run.error', run_id: request.run_id,
        error: ((error instanceof Error ? error.message : '') || 'Agent execution failed').slice(0, 4000) })
    }).finally(() => {
      tasks.delete(request.run_id)
      if (!stopped) changed()
    })
    tasks.set(request.run_id, { controller, promise })
    changed()
  }

  function open() {
    if (stopped) return
    activity = Date.now()
    const ws = new WebSocket(url, {
      headers: { Authorization: `Bearer ${config.token}` }, handshakeTimeout: 10_000, maxPayload: 32 * 1024 * 1024,
    })
    socket = ws
    let connectedAt: number | undefined
    // A proxy can complete the upgrade without ever delivering a welcome frame.
    const welcome = setTimeout(() => {
      if (stopped || socket !== ws || connected) return
      lastError = 'Timed out waiting for bridge.welcome'
      ws.terminate()
    }, 15_000)
    ws.on('error', (error: Error) => {
      if (socket !== ws || stopped) return
      lastError = error.message || 'WebSocket connection error'
      log(`${config.name} connection error (${url.href}): ${lastError}`)
      changed()
    })
    ws.on('ping', () => { activity = Date.now() })
    ws.on('pong', () => { activity = Date.now() })
    ws.on('message', (raw, binary) => {
      if (stopped || socket !== ws || ws.readyState !== WebSocket.OPEN) return
      activity = Date.now()
      try {
        if (binary) throw new Error('Expected a text frame')
        const event = bridgeDownSchema.parse(JSON.parse(raw.toString()))
        if (event.type === 'bridge.welcome') {
          if (connected) throw new Error('Unexpected bridge.welcome')
          clearTimeout(welcome)
          send(ws, {
            type: 'bridge.hello',
            hostname: hostname().slice(0, 255),
            driver: config.driver,
            cwd: config.cwd,
            allowed_roots: effectiveRoots(),
            version: BRIDGE_VERSION,
            session_model_options: providesModels,
            interactive_input: false,
            ...(config.driver === 'pi' ? { pi_steering: true } : {}),
          })
          connected = true
          lastError = undefined
          connectedAt = Date.now()
          log(`${config.name} connected`)
          changed()
          reportMetrics(ws)
        } else if (event.type === 'ping') {
          send(ws, { type: 'pong' })
          reportMetrics(ws)
        } else if (connected && event.type === 'run.abort') {
          tasks.get(event.run_id)?.controller.abort()
        } else if (connected && event.type === 'run.steer') {
          const task = tasks.get(event.run_id)
          const status = task?.steer && !task.controller.signal.aborted
            ? task.steer(event.instruction) : Promise.resolve('rejected' as const)
          void status.catch(() => 'unknown' as const).then(result => send(ws, { type: 'run.steer.result', request_id: event.request_id, status: result }))
        } else if (connected && event.type === 'run.start') {
          execute(ws, event)
        } else if (connected && event.type === 'models.list') {
          void listModels(ws, event.request_id, event.work_dir)
        } else if (connected && event.type === 'fs.list') {
          handleFsList(ws, event.request_id, event.path)
        } else if (connected && event.type === 'fs.tree') {
          handleFsTree(ws, event.request_id, event.path)
        } else if (connected && event.type === 'fs.read') {
          handleFsRead(ws, event.request_id, event.path, event.max_bytes)
        } else if (connected && event.type === 'git.exec') {
          handleGitExec(ws, event.request_id, event.cwd, event.op, event.path, event.staged)
        }
      } catch {
        log(`${config.name} received an invalid server frame`)
        ws.close(1008, 'Invalid server frame')
      }
    })
    ws.on('close', (code, reason) => {
      clearTimeout(welcome)
      if (socket !== ws || stopped) return
      socket = undefined
      connected = false
      for (const task of tasks.values()) task.controller.abort()
      if (code === 4001 && reason.toString() === 'Replaced by a new Bridge connection') {
        replaced = true
        lastError = 'Another Bridge took over this Agent. Reload or restart to reconnect.'
        log(config.name + ': ' + lastError)
        changed()
        return
      }
      // Short-lived upgrades must not keep resetting the backoff.
      if (connectedAt !== undefined && Date.now() - connectedAt >= 30_000) failures = 0
      const ceiling = Math.min(30_000, 500 * 2 ** Math.min(failures++, 8))
      const delay = Math.round(ceiling * (0.8 + Math.random() * 0.2))
      lastError ??= 'Disconnected (' + code + ')'
      log(config.name + ' disconnected (' + code + '). Reconnecting in ' + delay + 'ms.')
      changed()
      timer = setTimeout(open, delay)
    })
  }

  const heartbeat = setInterval(() => {
    if (socket && Date.now() - activity > HEARTBEAT_TIMEOUT) {
      lastError = 'Heartbeat timed out'
      socket.terminate()
    } else if (socket?.readyState === WebSocket.OPEN) socket.ping()
  }, CHECK_INTERVAL)
  open()
  return {
    config,
    get replaced() { return replaced },
    status: (): Status => ({ name: config.name, driver: config.driver, cwd: config.cwd, connected, active_tasks: tasks.size, ...(lastError ? { last_error: lastError } : {}) }),
    async stop() {
      stopped = true
      connected = false
      clearInterval(heartbeat)
      if (timer) clearTimeout(timer)
      socket?.terminate()
      for (const task of tasks.values()) task.controller.abort()
      await Promise.allSettled([...tasks.values()].map(task => task.promise))
    },
  }
}

export function startDaemon(paths: BridgePaths) {
  const config = readConfig(paths.config)
  mkdirSync(paths.logs, { recursive: true, mode: 0o700 })
  claimPid(paths.pid)
  const agents = new Map<string, ReturnType<typeof connectAgent>>()
  const retired = new Set<Promise<void>>()
  let running = true
  const log = (message: string) => appendFileSync(paths.log, `[${new Date().toISOString()}] ${message}\n`, { mode: 0o600 })

  function writeStatus() {
    writePrivate(paths.status, JSON.stringify({
      pid: process.pid, running, updated_at: Date.now(), agents: [...agents.values()].map(agent => agent.status()),
    }, null, 2) + '\n')
  }

  function apply(next: ReturnType<typeof readConfig>) {
    const desired = new Map(next.agents.map(agent => [agent.name, resolvedAgent(agent, next, paths.directory)]))
    for (const [name, connection] of agents) {
      if (!connection.replaced && isDeepStrictEqual(connection.config, desired.get(name))) { desired.delete(name); continue }
      agents.delete(name)
      const stopping = connection.stop().finally(() => retired.delete(stopping))
      retired.add(stopping)
    }
    for (const [name, agent] of desired) agents.set(name, connectAgent(agent, writeStatus, log))
    writeStatus()
  }

  try {
    apply(config)
    log('Bridge started')
  } catch (error) {
    for (const agent of agents.values()) void agent.stop()
    rmSync(paths.pid, { force: true })
    throw error
  }

  let stopping: Promise<void> | undefined
  return {
    reload() {
      if (!running) return
      try { apply(readConfig(paths.config)); log('Configuration reloaded') }
      catch { log('Configuration reload failed. Check bridge.yaml.') }
    },
    stop() {
      return stopping ??= (async () => {
        running = false
        try {
          await Promise.all([...agents.values()].map(agent => agent.stop()).concat([...retired]))
          writeStatus()
          log('Bridge stopped')
        } finally { rmSync(paths.pid, { force: true }) }
      })()
    },
  }
}
