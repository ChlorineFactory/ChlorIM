import { childEnvironment } from '@chiorim/shared/cli'
import { spawn, spawnSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import type { WebSocket } from 'ws'
import { terminalUpSchema } from '@chiorim/shared'
import type { TerminalDown } from '@chiorim/shared'

const IDLE_TIMEOUT_MS = 15 * 60_000
const RESIZE_PREFIX = '\x1b]9999;resize;'
const RESIZE_SUFFIX = '\x07'

const PTY_BRIDGE_PY = `
import fcntl, os, pty, select, signal, struct, sys, termios

shell = sys.argv[1]
cols = int(sys.argv[2])
rows = int(sys.argv[3])
pid, master_fd = pty.fork()
if pid == 0:
    os.execvp(shell, [shell, "-i"])

def set_size(c, r):
    try:
        fcntl.ioctl(master_fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
    except Exception:
        pass

set_size(cols, rows)
stdin_fd = sys.stdin.fileno()
stdout_fd = sys.stdout.fileno()
buf = b""
PREFIX = b"\\x1b]9999;resize;"
SUFFIX = b"\\x07"

try:
    while True:
        rlist, _, _ = select.select([master_fd, stdin_fd], [], [], 0.5)
        if master_fd in rlist:
            try:
                out = os.read(master_fd, 8192)
            except OSError:
                break
            if not out:
                break
            os.write(stdout_fd, out)
        if stdin_fd in rlist:
            data = os.read(stdin_fd, 8192)
            if not data:
                break
            buf += data
            while PREFIX in buf:
                idx = buf.index(PREFIX)
                if idx > 0:
                    os.write(master_fd, buf[:idx])
                    buf = buf[idx:]
                end = buf.find(SUFFIX, len(PREFIX))
                if end == -1:
                    break
                spec = buf[len(PREFIX):end].decode("ascii", "ignore")
                buf = buf[end + 1:]
                if "," in spec:
                    c_str, r_str = spec.split(",", 1)
                    try:
                        set_size(int(c_str), int(r_str))
                    except Exception:
                        pass
            if buf and PREFIX not in buf:
                # Keep trailing escape prefix if partial
                if buf.endswith(b"\\x1b"):
                    if len(buf) > 1:
                        os.write(master_fd, buf[:-1])
                        buf = buf[-1:]
                else:
                    os.write(master_fd, buf)
                    buf = b""
        wpid, status = os.waitpid(pid, os.WNOHANG)
        if wpid == pid:
            break
except KeyboardInterrupt:
    pass
finally:
    try:
        os.kill(pid, signal.SIGTERM)
    except Exception:
        pass
    try:
        _, status = os.waitpid(pid, 0)
        code = os.waitstatus_to_exitcode(status)
    except Exception:
        code = 0
    sys.exit(code if code >= 0 else 128 + abs(code))
`.trim()

let cachedPython3: boolean | undefined
function hasPython3Pty(): boolean {
  if (cachedPython3 !== undefined) return cachedPython3
  if (process.platform === 'win32') { cachedPython3 = false; return false }
  const res = spawnSync('python3', ['-c', 'import pty, termios, fcntl'], { stdio: 'ignore', timeout: 2000, env: childEnvironment() })
  cachedPython3 = res.status === 0
  return cachedPython3
}

function defaultShell(): string {
  if (process.platform === 'win32') return process.env.COMSPEC || 'cmd.exe'
  const candidates = [process.env.SHELL, '/bin/zsh', '/bin/bash', '/bin/sh'].filter((s): s is string => Boolean(s))
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch { /* try next */ }
  }
  return '/bin/sh'
}

function sendFrame(ws: WebSocket, frame: TerminalDown) {
  if (ws.readyState !== ws.OPEN) return
  if (ws.bufferedAmount > 4_000_000) { ws.terminate(); return }
  ws.send(JSON.stringify(frame), err => { if (err) ws.terminate() })
}

export function attachTerminal(ws: WebSocket, cwd: string, cols: number, rows: number, authorized: () => boolean) {
  const shell = defaultShell()
  const usePty = hasPython3Pty()
  const useGroup = process.platform !== 'win32'
  const env: NodeJS.ProcessEnv = {
    ...childEnvironment(),
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    LANG: process.env.LANG || 'en_US.UTF-8',
  }

  let child: ChildProcess
  try {
    child = usePty
      ? spawn('python3', ['-u', '-c', PTY_BRIDGE_PY, shell, String(cols), String(rows)], {
        cwd, env, detached: useGroup, stdio: ['pipe', 'pipe', 'pipe'],
      })
      : spawn(shell, process.platform === 'win32' ? [] : ['-i'], {
        cwd, env, detached: useGroup, stdio: ['pipe', 'pipe', 'pipe'],
      })
  } catch (error) {
    sendFrame(ws, { type: 'error', message: error instanceof Error ? error.message : 'Failed to start shell' })
    ws.close(1011, 'Shell start failed')
    return
  }

  let closed = false
  let idleTimer: NodeJS.Timeout | undefined
  const accessTimer = setInterval(checkAccess, 5000)
  accessTimer.unref()

  function checkAccess() {
    if (closed) return false
    if (authorized()) return true
    cleanup()
    ws.close(4001, 'Terminal access ended')
    return false
  }

  function killProcess() {
    if (!child.pid) return
    try {
      if (useGroup) process.kill(-child.pid, 'SIGTERM')
      else child.kill('SIGTERM')
    } catch { /* already exited */ }
    setTimeout(() => {
      if (!child.pid) return
      try {
        if (useGroup) process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch { /* already exited */ }
    }, 800).unref()
  }

  function resetIdle() {
    if (closed) return
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      sendFrame(ws, { type: 'error', message: 'Terminal idle timeout (15 minutes)' })
      ws.close(1000, 'Idle timeout')
    }, IDLE_TIMEOUT_MS)
  }

  function cleanup() {
    if (closed) return
    closed = true
    clearInterval(accessTimer)
    if (idleTimer) clearTimeout(idleTimer)
    killProcess()
  }

  resetIdle()
  sendFrame(ws, { type: 'ready', cwd, shell, pty: usePty })

  child.stdin?.on('error', () => { cleanup(); ws.close(1011, 'Shell input closed') })
  child.stdout?.on('data', (chunk: Buffer) => {
    resetIdle()
    sendFrame(ws, { type: 'output', data: chunk.toString('utf8') })
  })
  child.stderr?.on('data', (chunk: Buffer) => {
    resetIdle()
    sendFrame(ws, { type: 'output', data: chunk.toString('utf8') })
  })
  child.once('error', error => {
    sendFrame(ws, { type: 'error', message: error.message || 'Shell process error' })
    ws.close(1011, 'Shell error')
  })
  child.once('close', (code, signal) => {
    if (!closed) {
      closed = true
      clearInterval(accessTimer)
      if (idleTimer) clearTimeout(idleTimer)
      sendFrame(ws, { type: 'exit', code, signal })
      ws.close(1000, 'Shell exited')
    }
  })

  ws.on('message', (raw, binary) => {
    if (binary || !checkAccess()) return
    resetIdle()
    try {
      const parsed = terminalUpSchema.parse(JSON.parse(raw.toString()))
      if (parsed.type === 'ping') {
        sendFrame(ws, { type: 'pong' })
      } else if (parsed.type === 'input') {
        child.stdin?.write(parsed.data)
      } else if (parsed.type === 'resize' && usePty) {
        child.stdin?.write(`${RESIZE_PREFIX}${parsed.cols},${parsed.rows}${RESIZE_SUFFIX}`)
      }
    } catch {
      sendFrame(ws, { type: 'error', message: 'Invalid terminal frame' })
    }
  })

  ws.on('close', cleanup)
  ws.on('error', cleanup)
}
