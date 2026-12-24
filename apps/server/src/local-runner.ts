import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { localDriverSchema } from '@chiorim/shared'
import { type OnSteerReady, childEnvironment, cliDrivers, resolveExecutable, withAugmentedPath } from '@chiorim/shared/cli'
import type { BridgeFsList, BridgeRuntime, Delta, LocalAgentStatus, LocalDriverName, RunStart, RuntimeModelCatalog } from '@chiorim/shared'
import { discoverRuntimeModels } from '@chiorim/shared/runtime-models'
import type { BotRow } from './db.js'
import { ApiFailure } from './errors.js'

export type LocalAgentOptions = {
  enabled?: boolean
  allowedRoots?: string[]
  defaultCwd?: string
  env?: Record<string, string | undefined>
}

const SKIP_DIRS = new Set(['.git', 'node_modules', '.pnpm-store', '.svelte-kit', '__pycache__', '.DS_Store', '.Trash'])
const DRIVER_BINARIES: Record<LocalDriverName, string> = {
  codex: 'codex',
  'claude-code': 'claude',
  antigravity: 'agy',
  pi: 'pi',
}

function expandHome(value: string) {
  return resolve(value.replace(/^~(?=\/|$)/, () => homedir()))
}

function isWithinRoots(targetReal: string, roots: string[]) {
  return roots.some(rootReal => {
    const rel = relative(rootReal, targetReal)
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
  })
}

function parseRepoUrl(raw: string): { url: string; defaultName: string } {
  const value = raw.trim()
  if (!value || value.startsWith('-') || /[\s\0]/.test(value) || value.includes('..')) {
    throw new ApiFailure(400, 'INVALID_REPO', 'Invalid Git repository URL or owner/repo shorthand')
  }
  let url = value
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value)) {
    url = `https://github.com/${value.replace(/\.git$/, '')}.git`
  } else if (!/^https?:\/\/[A-Za-z0-9._-]+(?::\d+)?\/[A-Za-z0-9_./-]+(?:\.git)?$/.test(value)
    && !/^git@[A-Za-z0-9._-]+:[A-Za-z0-9_./-]+(?:\.git)?$/.test(value)) {
    throw new ApiFailure(400, 'INVALID_REPO', 'Use GitHub owner/repo, https://..., or git@host:owner/repo')
  }
  const tail = url.replace(/\/+$/, '').split(/[/:]/).filter(Boolean).at(-1)?.replace(/\.git$/, '') ?? ''
  if (!tail || tail === '.' || tail === '..' || /[\\/\0]/.test(tail)) {
    throw new ApiFailure(400, 'INVALID_REPO', 'Could not determine repository folder name')
  }
  return { url, defaultName: tail }
}

function sanitizeGitError(stderr: string) {
  return stderr.trim()
    .replace(/https?:\/\/[^@\s/]+@/gi, 'https://[REDACTED]@')
    .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
    .slice(-300)
}

export function createLocalRunner(options: LocalAgentOptions = {}) {
  const enabled = options.enabled ?? false
  const customEnv = options.env
  const tokenToBot = new Map<string, string>()
  let loopbackUrl: string | undefined
  const mergedEnv = () => childEnvironment(customEnv)

  function setServerUrl(url: string) { loopbackUrl = url }
  function botIdForToken(token: string) { return tokenToBot.get(token) }

  function allowedRoots(): string[] {
    const raw = options.allowedRoots?.length ? options.allowedRoots : [homedir(), process.cwd()]
    const seen = new Set<string>()
    const resolved: string[] = []
    for (const root of raw) {
      try {
        const real = realpathSync(expandHome(root))
        if (statSync(real).isDirectory() && !seen.has(real)) {
          seen.add(real)
          resolved.push(real)
        }
      } catch { /* Ignore missing root directories */ }
    }
    return resolved
  }

  function defaultCwd(): string {
    if (options.defaultCwd) {
      try {
        const real = realpathSync(expandHome(options.defaultCwd))
        const roots = allowedRoots()
        if (statSync(real).isDirectory() && isWithinRoots(real, roots)) return real
      } catch { /* Fall back to first allowed root */ }
    }
    return allowedRoots()[0] ?? homedir()
  }

  function homeDir(): string {
    try {
      const homeReal = realpathSync(homedir())
      if (isWithinRoots(homeReal, allowedRoots())) return homeReal
    } catch { /* Fall back to defaultCwd */ }
    return defaultCwd()
  }

  function resolveDir(target?: string | null, fallback?: string | null): string {
    const candidateRaw = target?.trim() || fallback?.trim() || defaultCwd()
    const candidate = expandHome(candidateRaw)
    let targetReal: string
    try {
      if (!statSync(candidate).isDirectory()) throw new Error('not a directory')
      targetReal = realpathSync(candidate)
    } catch {
      throw new ApiFailure(400, 'INVALID_PATH', `Directory "${candidateRaw}" does not exist on this server`)
    }
    const roots = allowedRoots()
    if (!roots.length || !isWithinRoots(targetReal, roots)) {
      throw new ApiFailure(400, 'INVALID_PATH', `Directory "${candidateRaw}" is outside allowed local roots`)
    }
    return targetReal
  }

  function listFs(requestedPath?: string, botDefaultCwd?: string | null, defaultToHome = false): BridgeFsList {
    if (!enabled) throw new ApiFailure(403, 'LOCAL_AGENT_DISABLED', 'Local agent execution is disabled on this server')
    const roots = allowedRoots()
    if (!requestedPath?.trim() && !defaultToHome) {
      const entries = roots.map(root => ({ name: basename(root) || root, path: root, kind: 'dir' as const }))
      return { path: '', parent: null, entries }
    }
    const dirReal = resolveDir(requestedPath?.trim() || (defaultToHome ? homeDir() : undefined), botDefaultCwd)
    const rawEntries = readdirSync(dirReal, { withFileTypes: true })
    const entries: BridgeFsList['entries'] = []
    for (const item of rawEntries) {
      if (SKIP_DIRS.has(item.name) || item.name.startsWith('.')) continue
      const full = join(dirReal, item.name)
      try {
        const real = realpathSync(full)
        if (!isWithinRoots(real, roots)) continue
        if (statSync(real).isDirectory()) entries.push({ name: item.name, path: real, kind: 'dir' })
      } catch { /* Skip unreadable entries */ }
      if (entries.length >= 200) break
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    const up = dirname(dirReal)
    const parent = up !== dirReal && isWithinRoots(up, roots) ? up : (!defaultToHome && roots.length > 1 ? '' : null)
    return { path: dirReal, parent, entries }
  }

  function mkdir(parentPath: string, name: string) {
    if (!enabled) throw new ApiFailure(403, 'LOCAL_AGENT_DISABLED', 'Local agent execution is disabled on this server')
    const trimmed = name.trim()
    if (!trimmed || trimmed === '.' || trimmed === '..' || /[\\/\0]/.test(trimmed)) {
      throw new ApiFailure(400, 'INVALID_NAME', 'Invalid folder name')
    }
    const parentReal = resolveDir(parentPath)
    const target = join(parentReal, trimmed)
    if (existsSync(target)) throw new ApiFailure(409, 'ALREADY_EXISTS', `Folder "${trimmed}" already exists`)
    try {
      mkdirSync(target, { recursive: false })
    } catch (error) {
      throw new ApiFailure(400, 'FS_ERROR', error instanceof Error ? error.message : 'Failed to create folder')
    }
    const real = realpathSync(target)
    if (!isWithinRoots(real, allowedRoots())) {
      rmSync(real, { recursive: true, force: true })
      throw new ApiFailure(400, 'INVALID_PATH', 'Created folder escapes allowed local roots')
    }
    return { path: real, name: basename(real) }
  }

  function removeDir(targetPath: string) {
    if (!enabled) throw new ApiFailure(403, 'LOCAL_AGENT_DISABLED', 'Local agent execution is disabled on this server')
    const candidate = expandHome(targetPath.trim())
    let stat: ReturnType<typeof lstatSync>
    try { stat = lstatSync(candidate) }
    catch { throw new ApiFailure(404, 'NOT_FOUND', 'Folder does not exist') }
    if (stat.isSymbolicLink()) throw new ApiFailure(400, 'INVALID_PATH', 'Refusing to delete symbolic links')
    if (!stat.isDirectory()) throw new ApiFailure(400, 'INVALID_PATH', 'Target is not a directory')
    const targetReal = realpathSync(candidate)
    const roots = allowedRoots()
    if (!roots.length || !isWithinRoots(targetReal, roots)) {
      throw new ApiFailure(400, 'INVALID_PATH', 'Folder is outside allowed local roots')
    }
    const protectedDirs = new Set<string>([...roots, resolve('/'), realpathSync(process.cwd())])
    try { protectedDirs.add(realpathSync(homedir())) } catch { /* ignore */ }
    if (protectedDirs.has(targetReal)) {
      throw new ApiFailure(400, 'PROTECTED_PATH', 'Cannot delete a root or home directory')
    }
    try {
      rmSync(targetReal, { recursive: true, force: false })
    } catch (error) {
      throw new ApiFailure(400, 'FS_ERROR', error instanceof Error ? error.message : 'Failed to delete folder')
    }
    return { ok: true as const }
  }

  async function cloneRepo(parentPath: string, repo: string, dirName?: string) {
    if (!enabled) throw new ApiFailure(403, 'LOCAL_AGENT_DISABLED', 'Local agent execution is disabled on this server')
    const parentReal = resolveDir(parentPath)
    const { url, defaultName } = parseRepoUrl(repo)
    const targetName = (dirName?.trim() || defaultName).trim()
    if (!targetName || targetName === '.' || targetName === '..' || /[\\/\0]/.test(targetName)) {
      throw new ApiFailure(400, 'INVALID_NAME', 'Invalid target folder name')
    }
    const targetPath = join(parentReal, targetName)
    if (existsSync(targetPath)) throw new ApiFailure(409, 'ALREADY_EXISTS', `Folder "${targetName}" already exists`)
    const env = { ...mergedEnv(), GIT_TERMINAL_PROMPT: '0' }
    await new Promise<void>((resolveClone, rejectClone) => {
      const child = spawn('git', ['clone', '--', url, targetName], {
        cwd: parentReal, env, stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stderr = ''
      const timer = setTimeout(() => {
        child.kill('SIGTERM')
        rejectClone(new ApiFailure(504, 'CLONE_TIMEOUT', 'git clone timed out after 120 seconds'))
      }, 120_000)
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4096) })
      child.once('error', (error: NodeJS.ErrnoException) => {
        clearTimeout(timer)
        rejectClone(new ApiFailure(500, 'GIT_UNAVAILABLE', error.code === 'ENOENT' ? 'git is not installed on this server' : 'Failed to start git'))
      })
      child.once('close', code => {
        clearTimeout(timer)
        if (code === 0) resolveClone()
        else rejectClone(new ApiFailure(400, 'CLONE_FAILED', sanitizeGitError(stderr) || `git clone exited with code ${code}`))
      })
    })
    const real = realpathSync(targetPath)
    return { path: real, name: basename(real) }
  }

  let cachedDrivers: { at: number; value: LocalAgentStatus['drivers'] } | undefined
  function detectDrivers(): LocalAgentStatus['drivers'] {
    if (!customEnv && cachedDrivers && Date.now() - cachedDrivers.at < 15_000) return cachedDrivers.value
    const env = mergedEnv()
    const check = (name: LocalDriverName) => {
      const binary = DRIVER_BINARIES[name]
      const found = resolveExecutable(binary, env)
      return { available: Boolean(found), binary, path: found }
    }
    const value: LocalAgentStatus['drivers'] = {
      codex: check('codex'),
      'claude-code': check('claude-code'),
      antigravity: check('antigravity'),
      pi: check('pi'),
    }
    if (!customEnv) cachedDrivers = { at: Date.now(), value }
    return value
  }

  function status(): LocalAgentStatus {
    return {
      enabled,
      hostname: hostname().slice(0, 255),
      default_cwd: defaultCwd(),
      allowed_roots: allowedRoots(),
      drivers: detectDrivers(),
    }
  }

  function runtimeMeta(bot: BotRow): BridgeRuntime | undefined {
    if (!enabled || bot.mode !== 'local') return undefined
    const driver = localDriverSchema.catch('codex').parse(bot.driver_hint)
    let cwd = defaultCwd()
    if (bot.local_cwd) {
      try { cwd = resolveDir(bot.local_cwd) } catch { /* Fall back to defaultCwd */ }
    }
    return {
      hostname: hostname().slice(0, 255),
      driver,
      cwd,
      allowed_roots: allowedRoots(),
      version: 'local',
      session_model_options: true,
    }
  }

  const modelCatalogs = new Map<string, { expires: number; result: Promise<RuntimeModelCatalog | null> }>()

  function listModels(bot: BotRow, workDir?: string | null) {
    if (!enabled || bot.mode !== 'local') return Promise.resolve(null)
    const driver = runtimeMeta(bot)?.driver as LocalDriverName | undefined
    if (!driver) return Promise.resolve(null)
    let cwd: string
    try { cwd = resolveDir(workDir, bot.local_cwd) } catch { return Promise.resolve(null) }
    const env = withAugmentedPath(mergedEnv())
    const executable = resolveExecutable(DRIVER_BINARIES[driver], env)
    if (!executable) return Promise.resolve(null)
    const key = JSON.stringify([driver, cwd, executable])
    const now = Date.now()
    const cached = modelCatalogs.get(key)
    if (cached && cached.expires > now) return cached.result
    const result = discoverRuntimeModels(driver, { cwd, env, executable }).catch(() => null)
    modelCatalogs.set(key, { expires: now + 30_000, result })
    if (modelCatalogs.size > 64) modelCatalogs.delete(modelCatalogs.keys().next().value!)
    void result.then(value => { if (!value && modelCatalogs.get(key)?.result === result) modelCatalogs.delete(key) })
    return result
  }

  async function run(
    bot: BotRow, request: RunStart, signal: AbortSignal, emit: (delta: Delta) => void,
    extraEnv?: Record<string, string>, onReady?: OnSteerReady,
  ): Promise<string | undefined> {
    if (!enabled) throw new Error('Local agent execution is disabled on this server')
    const driver = localDriverSchema.parse(bot.driver_hint ?? 'codex')
    const cwd = resolveDir(request.work_dir, bot.local_cwd)
    signal.throwIfAborted()
    const token = loopbackUrl ? 'chior_bot_' + randomBytes(32).toString('hex') : undefined
    const revoke = () => { if (token) tokenToBot.delete(token) }
    if (token) tokenToBot.set(token, bot.user_id)
    signal.addEventListener('abort', revoke, { once: true })
    try {
      const env = withAugmentedPath({ ...mergedEnv(), ...extraEnv, CHIORIM_CHANNEL_ID: request.channel_id,
        ...(token ? { CHIORIM_URL: loopbackUrl, CHIORIM_TOKEN: token } : {}),
      })
      return await cliDrivers[driver](request, cwd, env, bot.permission_mode ?? 'default', bot.model, signal, emit, onReady)
    } finally {
      signal.removeEventListener('abort', revoke)
      revoke()
    }
  }

  return {
    enabled, allowedRoots, defaultCwd, homeDir, resolveDir, listFs, mkdir, removeDir, cloneRepo,
    status, runtimeMeta, listModels, run, setServerUrl, botIdForToken,
  }
}

export type LocalRunner = ReturnType<typeof createLocalRunner>
