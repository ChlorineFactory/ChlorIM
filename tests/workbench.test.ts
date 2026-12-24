import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { expect, test, vi } from 'vitest'
import type {
  BotWriteResponse, Channel, CodeFileResponse, CodeTreeResponse, GitCommitResponse,
  GitDiffResponse, GitStatusResponse, TerminalDown, Workspace,
} from '@chiorim/shared'
import { cleanup, harness } from './support.js'

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, {
    cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim()
}

test('serves channel code tree, syntax-ready file preview, binary detection, and blocks path traversal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chiorim-wb-code-'))
  cleanup(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'src'), { recursive: true })
  mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true })
  writeFileSync(join(root, 'README.md'), '# Workbench\n')
  writeFileSync(join(root, 'src', 'index.ts'), 'export const hello = "world"\n')
  writeFileSync(join(root, 'logo.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x00, 0x01, 0x02]))
  writeFileSync(join(root, 'node_modules', 'pkg', 'ignored.js'), 'ignored')

  const h = await harness({ localAgent: { enabled: true, allowedRoots: [root], defaultCwd: root } })
  const admin = await h.person('wb_admin')
  const ws = await h.api<Workspace>('POST', '/api/workspaces', admin.token, { name: 'Repo', work_dir: root }, 201)
  const channels = await h.api<Channel[]>('GET', '/api/channels', admin.token)
  const room = channels.find(c => c.workspace_id === ws.id)!

  const tree = await h.api<CodeTreeResponse>('GET', `/api/channels/${room.id}/code/tree`, admin.token)
  expect(tree.entries.map(e => `${e.kind}:${e.name}`)).toEqual(['dir:src', 'file:logo.bin', 'file:README.md'])
  expect(tree.parent_rel).toBeNull()

  const sub = await h.api<CodeTreeResponse>('GET', `/api/channels/${room.id}/code/tree?path=src`, admin.token)
  expect(sub.rel_path).toBe('src')
  expect(sub.parent_rel).toBe('')
  expect(sub.entries.map(e => e.rel_path)).toEqual(['src/index.ts'])

  const file = await h.api<CodeFileResponse>('GET', `/api/channels/${room.id}/code/file?path=src/index.ts`, admin.token)
  expect(file.language).toBe('typescript')
  expect(file.binary).toBe(false)
  expect(file.content).toContain('export const hello')

  const bin = await h.api<CodeFileResponse>('GET', `/api/channels/${room.id}/code/file?path=logo.bin`, admin.token)
  expect(bin.binary).toBe(true)
  expect(bin.content).toBe('')

  // Path traversal outside workspace root must be rejected
  await h.api('GET', `/api/channels/${room.id}/code/file?path=../../etc/passwd`, admin.token, undefined, 403)
})

test('supports Git status, diff, stage, commit, branch checkout, discard, and enforces admin-only writes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chiorim-wb-git-'))
  cleanup(() => rmSync(root, { recursive: true, force: true }))
  git(root, 'init', '-b', 'main')
  git(root, 'config', 'user.email', 'test@chiorim.local')
  git(root, 'config', 'user.name', 'ChiorIM Test')
  writeFileSync(join(root, 'app.ts'), 'export const version = 1\n')
  git(root, 'add', 'app.ts')
  git(root, 'commit', '-m', 'init')

  // Create one modified tracked file and one untracked file
  writeFileSync(join(root, 'app.ts'), 'export const version = 2\n')
  writeFileSync(join(root, 'notes.md'), 'hello diff\n')

  const h = await harness({ localAgent: { enabled: true, allowedRoots: [root], defaultCwd: root } })
  const admin = await h.person('git_admin')
  const member = await h.person('git_member', await h.invite(admin.token))
  const ws = await h.api<Workspace>('POST', '/api/workspaces', admin.token, { name: 'GitRepo', work_dir: root }, 201)
  const channels = await h.api<Channel[]>('GET', '/api/channels', admin.token)
  const room = channels.find(c => c.workspace_id === ws.id)!

  // Both admin and regular member can read status & diff
  const st = await h.api<GitStatusResponse>('GET', `/api/channels/${room.id}/git/status`, member.token)
  expect(st.is_repo).toBe(true)
  expect(st.branch).toBe('main')
  expect(st.clean).toBe(false)
  expect(st.files.map(f => f.path).sort()).toEqual(['app.ts', 'notes.md'])

  const trackedDiff = await h.api<GitDiffResponse>('GET', `/api/channels/${room.id}/git/diff?path=app.ts`, member.token)
  expect(trackedDiff.diff).toContain('-export const version = 1')
  expect(trackedDiff.diff).toContain('+export const version = 2')

  const untrackedDiff = await h.api<GitDiffResponse>('GET', `/api/channels/${room.id}/git/diff?path=notes.md`, member.token)
  expect(untrackedDiff.diff).toContain('+hello diff')

  // Regular member cannot stage/commit/checkout/discard
  await h.api('POST', `/api/channels/${room.id}/git/commit`, member.token, { message: 'nope', stage_all: true }, 403)
  await h.api('POST', `/api/channels/${room.id}/git/discard`, member.token, { path: 'notes.md' }, 403)

  // Admin discards untracked file, stages app.ts, commits, and creates a new branch
  await h.api('POST', `/api/channels/${room.id}/git/discard`, admin.token, { path: 'notes.md' })
  await h.api('POST', `/api/channels/${room.id}/git/stage`, admin.token, { paths: ['app.ts'] })
  const committed = await h.api<GitCommitResponse>('POST', `/api/channels/${room.id}/git/commit`, admin.token, { message: 'bump version' })
  expect(committed.ok).toBe(true)
  expect(committed.hash.length).toBeGreaterThanOrEqual(6)

  const clean = await h.api<GitStatusResponse>('GET', `/api/channels/${room.id}/git/status`, admin.token)
  expect(clean.clean).toBe(true)

  await h.api('POST', `/api/channels/${room.id}/git/checkout`, admin.token, { branch: 'feat/demo', create: true })
  const switched = await h.api<GitStatusResponse>('GET', `/api/channels/${room.id}/git/status`, admin.token)
  expect(switched.branch).toBe('feat/demo')
  expect(readFileSync(join(root, 'app.ts'), 'utf8')).toBe('export const version = 2\n')
})

test('opens admin-only Web PTY terminal in channel directory and blocks non-admins', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chiorim-wb-term-'))
  cleanup(() => rmSync(root, { recursive: true, force: true }))
  const h = await harness({ localAgent: { enabled: true, allowedRoots: [root], defaultCwd: root } })
  const admin = await h.person('term_admin')
  const member = await h.person('term_member', await h.invite(admin.token))
  const ws = await h.api<Workspace>('POST', '/api/workspaces', admin.token, { name: 'TermDir', work_dir: root }, 201)
  const channels = await h.api<Channel[]>('GET', '/api/channels', admin.token)
  const room = channels.find(c => c.workspace_id === ws.id)!

  // Non-admin must be rejected with 403
  const denied = new WebSocket(`${h.wsUrl}/ws/terminal?channel_id=${room.id}&token=${member.token}`)
  const [deniedErr] = await once(denied, 'error')
  expect(String(deniedErr)).toContain('403')

  // Admin connects, executes a command, and exits cleanly
  const term = new WebSocket(`${h.wsUrl}/ws/terminal?channel_id=${room.id}&token=${admin.token}`)
  cleanup(() => { if (term.readyState <= WebSocket.OPEN) term.close() })
  const frames: TerminalDown[] = []
  let output = ''
  term.on('message', raw => {
    const parsed = JSON.parse(raw.toString()) as TerminalDown
    frames.push(parsed)
    if (parsed.type === 'output') output += parsed.data
  })

  await vi.waitFor(() => expect(frames.some(f => f.type === 'ready')).toBe(true), { timeout: 5000 })
  term.send(JSON.stringify({ type: 'input', data: 'echo CHLORIM_TERM_OK\r' }))
  await vi.waitFor(() => expect(output).toContain('CHLORIM_TERM_OK'), { timeout: 5000 })
  term.send(JSON.stringify({ type: 'input', data: 'exit\r' }))
  await once(term, 'close')
})

test('routes code tree, file read, and git status over remote Bridge WebSocket RPC', async () => {
  const h = await harness()
  const admin = await h.person('remote_wb_admin')
  const bot = await h.api<BotWriteResponse>('POST', '/api/bots', admin.token, {
    mode: 'bridge', username: 'remote_dev', display_name: 'Remote Dev', driver_hint: 'codex',
  }, 201)

  const bridge = new WebSocket(`${h.wsUrl}/ws/bridge`, { headers: { Authorization: `Bearer ${bot.bot_token}` } })
  cleanup(() => { if (bridge.readyState <= WebSocket.OPEN) bridge.close() })
  let ready = false
  bridge.on('message', raw => {
    const msg = JSON.parse(raw.toString()) as Record<string, unknown>
    if (msg.type === 'bridge.welcome') {
      bridge.send(JSON.stringify({
        type: 'bridge.hello', hostname: 'remote-box', driver: 'codex',
        cwd: '/srv/app', allowed_roots: ['/srv/app'], version: '0.5.0',
      }))
      ready = true
    } else if (msg.type === 'fs.tree') {
      bridge.send(JSON.stringify({
        type: 'fs.tree.result', request_id: msg.request_id, path: '/srv/app', parent: null,
        entries: [{ name: 'main.py', path: '/srv/app/main.py', kind: 'file', size: 18 }],
      }))
    } else if (msg.type === 'fs.read') {
      bridge.send(JSON.stringify({
        type: 'fs.read.result', request_id: msg.request_id, path: '/srv/app/main.py',
        size: 18, truncated: false, binary: false, content: 'print("from box")\n',
      }))
    } else if (msg.type === 'git.exec') {
      bridge.send(JSON.stringify({
        type: 'git.exec.result', request_id: msg.request_id, ok: true,
        stdout: '# branch.head main\n1 .M N... 100644 100644 100644 abc def main.py\n', stderr: '',
      }))
    }
  })

  await vi.waitFor(() => expect(ready).toBe(true))
  const ws = await h.api<Workspace>('POST', '/api/workspaces', admin.token, {
    name: 'RemoteApp', work_dir: '/srv/app', host_bot_id: bot.user_id,
  }, 201)
  const channels = await h.api<Channel[]>('GET', '/api/channels', admin.token)
  const room = channels.find(c => c.workspace_id === ws.id)!

  const tree = await h.api<CodeTreeResponse>('GET', `/api/channels/${room.id}/code/tree`, admin.token)
  expect(tree.remote_bot_id).toBe(bot.user_id)
  expect(tree.entries[0]?.rel_path).toBe('main.py')

  const file = await h.api<CodeFileResponse>('GET', `/api/channels/${room.id}/code/file?path=main.py`, admin.token)
  expect(file.language).toBe('python')
  expect(file.content).toBe('print("from box")\n')

  const st = await h.api<GitStatusResponse>('GET', `/api/channels/${room.id}/git/status`, admin.token)
  expect(st.is_repo).toBe(true)
  expect(st.branch).toBe('main')
  expect(st.files[0]?.path).toBe('main.py')
})

test('limits local Git previews and staging to the channel subtree, treating file names literally', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chiorim-wb-scope-'))
  cleanup(() => rmSync(root, { recursive: true, force: true }))
  const cwd = join(root, 'web')
  mkdirSync(cwd)
  git(root, 'init', '-b', 'main')
  writeFileSync(join(root, '.gitignore'), 'ignored.txt\n')
  writeFileSync(join(root, 'outside.ts'), 'outside\n')
  const file = 'web/[界面].ts'
  writeFileSync(join(root, file), 'before\n')
  writeFileSync(join(cwd, '界.ts'), 'before\n')
  git(root, 'add', '.')
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', 'commit', '-m', 'init')
  writeFileSync(join(root, file), 'updated\n')
  writeFileSync(join(cwd, '界.ts'), 'other file\n')
  writeFileSync(join(cwd, 'ignored.txt'), 'ignored\n')
  writeFileSync(join(cwd, '新 文件.ts'), 'new file\n')
  writeFileSync(join(root, 'outside.ts'), 'outside change\n')
  const h = await harness({ localAgent: { enabled: true, allowedRoots: [cwd], defaultCwd: cwd } })
  const owner = await h.person('owner')
  const folder = await h.api<Workspace>('POST', '/api/workspaces', owner.token, { name: 'Web', work_dir: cwd }, 201)
  const rooms = await h.api<Channel[]>('GET', '/api/channels', owner.token)
  const base = '/api/channels/' + rooms.find(room => room.workspace_id === folder.id)!.id + '/git/'
  const status = await h.api<GitStatusResponse>('GET', base + 'status', owner.token)
  expect(status.channel_prefix).toBe('web/')
  expect(status.files.map(f => f.path).sort()).toEqual([file, 'web/新 文件.ts', 'web/界.ts'].sort())
  const diff = (path: string) => h.api<GitDiffResponse>('GET', base + 'diff?path=' + encodeURIComponent(path), owner.token)
  expect((await diff(file)).diff).toContain('+updated')
  expect((await diff(file)).diff).not.toContain('other file')
  expect((await diff('web/新 文件.ts')).diff).toContain('+new file')
  expect((await diff('web/ignored.txt')).diff).toBe('')
  expect((await h.api<GitDiffResponse>('GET', base + 'diff', owner.token)).diff).not.toContain('outside change')
  await h.api('GET', base + 'diff?path=outside.ts', owner.token, undefined, 403)
  await h.api('POST', base + 'stage', owner.token, { paths: ['outside.ts'] }, 403)
  await h.api('POST', base + 'discard', owner.token, { path: 'web/ignored.txt' }, 400)
  await h.api('POST', base + 'stage', owner.token, { paths: [file] })
  expect(git(root, '-c', 'core.quotePath=false', 'diff', '--cached', '--name-only')).toBe(file)
  await h.api('POST', base + 'stage', owner.token, { all: true })
  expect(git(root, 'diff', '--cached', '--name-only')).not.toContain('outside.ts')
  git(root, 'add', 'outside.ts')
  await h.api('POST', base + 'commit', owner.token, { message: 'do not commit hidden changes' }, 409)
})
