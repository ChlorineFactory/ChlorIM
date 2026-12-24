import { spawn } from 'node:child_process'
import { accessSync, constants, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { Writable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'

/** Preserve CLI login/configuration, but never pass the server's own secrets
 * or a parent task's credentials through to tools, terminals or Git. */
export function childEnvironment(overrides?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...process.env, ...overrides }
  for (const key of Object.keys(env)) {
    if (/^(?:APP_SECRET|DATABASE_PATH|CHIORIM_(?:TOKEN|URL|CHANNEL_ID|WORKSPACE_ID|TRIGGER_MESSAGE_ID)|CHLORIM_BOT_TOKEN)$/i.test(key)) delete env[key]
  }
  return env
}

function candidateBinDirs(env: NodeJS.ProcessEnv): string[] {
  const home = env.HOME?.trim() || homedir()
  const dirs = new Set<string>()
  for (const part of (env.PATH ?? '').split(delimiter)) {
    if (part.trim()) dirs.add(part.trim())
  }
  const extra = [
    join(home, '.local', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, '.npm', 'bin'),
    join(home, '.pnpm'),
    join(home, '.local', 'share', 'pnpm'),
    join(home, '.volta', 'bin'),
    join(home, '.fnm', 'current', 'bin'),
    join(home, '.asdf', 'shims'),
    join(home, '.mise', 'shims'),
    join(home, '.cargo', 'bin'),
    join(home, 'bin'),
  ]
  if (process.platform !== 'win32') {
    extra.push('/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', '/usr/bin', '/bin')
  }
  // Include newest nvm-managed Node bin directory if present (common on Ubuntu/macOS).
  const nvmDir = join(home, '.nvm', 'versions', 'node')
  try {
    const versions = readdirSync(nvmDir).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    for (const ver of versions.slice(0, 3)) extra.push(join(nvmDir, ver, 'bin'))
  } catch { /* nvm not installed */ }

  for (const dir of extra) {
    try {
      if (statSync(dir).isDirectory()) dirs.add(dir)
    } catch { /* Directory does not exist */ }
  }
  return [...dirs]
}

export function withAugmentedPath(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...env, PATH: candidateBinDirs(env).join(delimiter) }
}

export function resolveExecutable(binary: string, env: NodeJS.ProcessEnv): string | null {
  const exts = process.platform === 'win32' ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';') : ['']
  for (const dir of candidateBinDirs(env)) {
    for (const ext of exts) {
      const candidate = join(dir, binary + ext)
      try {
        accessSync(candidate, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
        if (statSync(candidate).isFile()) return candidate
      } catch { /* Try next directory */ }
    }
  }
  return null
}

/** Cancel the whole process group, including tools launched by the CLI. */
export async function* processJson(
  executable: string, args: string[], cwd: string | undefined, env: NodeJS.ProcessEnv, signal: AbortSignal,
  input: string | ((stdin: Writable) => void),
): AsyncGenerator<Record<string, unknown>> {
  signal.throwIfAborted()
  const useGroup = process.platform !== 'win32'
  const child = spawn(executable, args, {
    cwd, env, detached: useGroup, stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stderr = ''
  let spawnError: Error | undefined
  let forceKill: NodeJS.Timeout | undefined
  let exited = false
  const exit = new Promise<{ code: number | null; signal: string | null }>(resolveExit => {
    child.once('error', (error: Error) => { spawnError = error })
    child.once('close', (code, exitSignal) => { exited = true; resolveExit({ code, signal: exitSignal }) })
  })

  function kill(sig: NodeJS.Signals) {
    if (!child.pid) return
    try {
      if (useGroup) process.kill(-child.pid, sig)
      else child.kill(sig)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') child.kill(sig)
    }
  }

  function abort() {
    if (forceKill) return
    kill('SIGTERM')
    forceKill = setTimeout(() => kill('SIGKILL'), 1000)
  }

  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4096) })
  child.stdin.on('error', () => {})
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  const decoder = new StringDecoder('utf8')
  let buffer = ''

  function parseLine(line: string) {
    if (line.length > 1_000_000) throw new Error('Driver output line exceeded the limit')
    let value: unknown
    try { value = JSON.parse(line) } catch { throw new Error('Expected valid JSONL from the CLI') }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSONL object from the CLI')
    return value as Record<string, unknown>
  }

  try {
    if (typeof input === 'string') child.stdin.end(input)
    else input(child.stdin)
    for await (const chunk of child.stdout) {
      signal.throwIfAborted()
      buffer += decoder.write(chunk as Buffer)
      const lines = buffer.split('\n')
      buffer = lines.pop()!
      if (buffer.length > 1_000_000) throw new Error('Driver output line exceeded the limit')
      for (const line of lines) if (line.trim()) yield parseLine(line)
    }
    buffer += decoder.end()
    if (buffer.trim()) yield parseLine(buffer)
    const result = await exit
    signal.throwIfAborted()
    if (spawnError) {
      throw new Error((spawnError as NodeJS.ErrnoException).code === 'ENOENT'
        ? `Could not start ${executable}. Check that the executable and working directory exist.`
        : `Could not start CLI "${executable}"`, { cause: spawnError })
    }
    if (result.code !== 0) {
      const sanitized = stderr.trim()
        .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
        .replace(/chior_(?:bot|wh)_[a-f0-9]+/gi, '[REDACTED]')
        .replace(/\bsk-[A-Za-z0-9_-]{12,}/g, 'sk-[REDACTED]')
        .slice(-300)
      const detail = sanitized ? `: ${sanitized}` : ''
      throw new Error(`${executable} exited with ${result.code ?? result.signal}${detail}`)
    }
  } finally {
    signal.removeEventListener('abort', abort)
    if (!exited) {
      abort()
      await exit
    }
    if (forceKill) {
      clearTimeout(forceKill)
      kill('SIGKILL')
    }
  }
}
