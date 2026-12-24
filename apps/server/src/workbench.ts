import { childEnvironment } from '@chiorim/shared/cli'
import { execFile } from 'node:child_process'
import { lstatSync, openSync, readSync, closeSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  gitCheckoutSchema, gitCommitSchema, gitDiscardSchema, gitStageSchema,
} from '@chiorim/shared'
import type {
  CodeFileResponse, CodeTreeEntry, CodeTreeResponse, GitDiffResponse, GitFileStatus, GitStatusResponse, User,
} from '@chiorim/shared'
import type { App, Services } from './app.js'
import { ApiFailure, body, fail } from './errors.js'

const SKIP_DIRS = new Set(['.git', 'node_modules', '.pnpm-store', '.svelte-kit', '__pycache__', '.DS_Store', '.Trash'])
const MAX_FILE_BYTES = 512 * 1024
const MAX_DIFF_BYTES = 1024 * 1024
const MAX_TREE_ENTRIES = 300

const EXT_LANGUAGE: Record<string, string> = {
  '.ts': 'typescript', '.tsx': 'typescript', '.mts': 'typescript', '.cts': 'typescript',
  '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript',
  '.svelte': 'xml', '.html': 'xml', '.htm': 'xml', '.xml': 'xml', '.svg': 'xml', '.vue': 'xml',
  '.css': 'css', '.scss': 'css',
  '.json': 'json', '.jsonc': 'json',
  '.py': 'python', '.pyw': 'python',
  '.sh': 'bash', '.bash': 'bash', '.zsh': 'bash',
  '.go': 'go', '.rs': 'rust', '.sql': 'sql',
  '.yaml': 'yaml', '.yml': 'yaml', '.toml': 'yaml',
  '.md': 'markdown', '.mdx': 'markdown',
}

function languageFor(filename: string): string {
  const lower = filename.toLowerCase()
  if (lower === 'dockerfile') return 'bash'
  if (lower === 'makefile') return 'bash'
  return EXT_LANGUAGE[extname(lower)] ?? 'plaintext'
}

function toPosix(p: string) {
  return sep === '\\' ? p.replaceAll('\\', '/') : p
}

function isWithin(targetReal: string, rootReal: string) {
  const rel = relative(rootReal, targetReal)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function resolveInsideRoot(rootReal: string, relInput?: string | null): string {
  const cleaned = (relInput ?? '').trim()
  if (!cleaned || cleaned === '.' || cleaned === '/') return rootReal
  if (cleaned.includes('\0')) fail(400, 'INVALID_PATH', 'Path contains invalid characters')
  const candidate = isAbsolute(cleaned) ? resolve(cleaned) : resolve(rootReal, cleaned)
  if (!isWithin(candidate, rootReal)) fail(403, 'PATH_OUTSIDE_ROOT', 'Requested path escapes the channel workspace')
  let real: string
  try { real = realpathSync(candidate) }
  catch { fail(404, 'PATH_NOT_FOUND', `Path "${cleaned}" does not exist`) }
  if (!isWithin(real, rootReal)) fail(403, 'PATH_OUTSIDE_ROOT', 'Requested path escapes the channel workspace')
  return real
}

function runGit(
  cwd: string,
  args: string[],
  timeoutMs = 15_000,
  extraEnv?: Record<string, string>,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolveGit, rejectGit) => {
    execFile('git', args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...childEnvironment(), GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...extraEnv },
    }, (error, stdout, stderr) => {
      if (error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
        rejectGit(new ApiFailure(500, 'GIT_UNAVAILABLE', 'git is not installed on this server'))
        return
      }
      const code = error && typeof error.code === 'number' ? error.code : error ? 1 : 0
      resolveGit({ code, stdout: stdout ?? '', stderr: stderr ?? '' })
    })
  })
}

async function localRepo(cwd: string) {
  const top = await runGit(cwd, ['rev-parse', '--show-toplevel'])
  if (top.code !== 0 || !top.stdout.trim()) return null
  const root = realpathSync(top.stdout.replace(/\r?\n$/, ''))
  const scope = toPosix(relative(root, cwd))
  return { root, scope: scope || '.', prefix: scope ? scope + '/' : '' }
}

async function requireRepo(cwd: string) {
  const repo = await localRepo(cwd)
  if (!repo) fail(400, 'NOT_A_GIT_REPO', 'Directory is not a Git repository')
  return repo
}

function checkGitPath(path: string, prefix: string) {
  if (!path.startsWith(prefix)) fail(403, 'PATH_OUTSIDE_ROOT', 'File is outside the channel workspace')
  if (path.includes('\0') || path.includes('\\') || path.split('/').some(part => !part || part === '.' || part === '..')) {
    fail(400, 'INVALID_PATH', 'Invalid Git path')
  }
}

async function isUntracked(root: string, path: string) {
  const result = await runGit(root, ['--literal-pathspecs', 'ls-files', '--others', '--exclude-standard', '-z', '--', path])
  return result.code === 0 && result.stdout.split('\0').includes(path)
}

export function parseGitPorcelainV2(raw: string): {
  branch: string | null
  upstream: string | null
  ahead: number
  behind: number
  files: GitFileStatus[]
} {
  let branch: string | null = null
  let upstream: string | null = null
  let ahead = 0
  let behind = 0
  const files: GitFileStatus[] = []

  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue
    if (line.startsWith('# branch.head ')) {
      const value = line.slice('# branch.head '.length).trim()
      branch = value === '(detached)' ? 'HEAD (detached)' : value
    } else if (line.startsWith('# branch.upstream ')) {
      upstream = line.slice('# branch.upstream '.length).trim()
    } else if (line.startsWith('# branch.ab ')) {
      const match = /\+(\d+)\s+-(\d+)/.exec(line)
      if (match) {
        ahead = Number(match[1]) || 0
        behind = Number(match[2]) || 0
      }
    } else if (line.startsWith('1 ') || line.startsWith('2 ')) {
      const parts = line.split(' ')
      const xy = parts[1] ?? '..'
      const x = xy[0] ?? '.'
      const y = xy[1] ?? '.'
      if (line.startsWith('1 ')) {
        const path = parts.slice(8).join(' ')
        if (path) {
          files.push({
            path, index_status: x, worktree_status: y,
            staged: x !== '.', unstaged: y !== '.', untracked: false,
          })
        }
      } else {
        const rest = parts.slice(9).join(' ')
        const [newPath, origPath] = rest.split('\t')
        if (newPath) {
          files.push({
            path: newPath, orig_path: origPath, index_status: x, worktree_status: y,
            staged: x !== '.', unstaged: y !== '.', untracked: false,
          })
        }
      }
    } else if (line.startsWith('u ')) {
      const parts = line.split(' ')
      const xy = parts[1] ?? 'UU'
      const path = parts.slice(10).join(' ')
      if (path) {
        files.push({
          path, index_status: xy[0] ?? 'U', worktree_status: xy[1] ?? 'U',
          staged: false, unstaged: true, untracked: false,
        })
      }
    } else if (line.startsWith('? ')) {
      const path = line.slice(2)
      if (path) {
        files.push({
          path, index_status: '?', worktree_status: '?',
          staged: false, unstaged: true, untracked: true,
        })
      }
    }
  }
  return { branch, upstream, ahead, behind, files }
}

function readLocalFile(filePath: string, maxBytes = MAX_FILE_BYTES) {
  const info = statSync(filePath)
  if (!info.isFile()) fail(400, 'NOT_A_FILE', 'Target path is not a file')
  const toRead = Math.min(info.size, maxBytes)
  const buf = Buffer.allocUnsafe(toRead)
  const fd = openSync(filePath, 'r')
  let bytesRead = 0
  try {
    while (bytesRead < toRead) {
      const chunk = readSync(fd, buf, bytesRead, toRead - bytesRead, bytesRead)
      if (chunk === 0) break
      bytesRead += chunk
    }
  } finally { closeSync(fd) }
  const slice = buf.subarray(0, bytesRead)
  const sample = slice.subarray(0, Math.min(slice.length, 8192))
  const binary = sample.includes(0)
  return {
    size: info.size,
    truncated: info.size > maxBytes,
    binary,
    content: binary ? '' : slice.toString('utf8'),
  }
}

export function registerWorkbench(app: App, { chat, realtime, localRunner, permissions, audit }: Services) {
  function resolveTarget(channelId: string, user: User):
    | { kind: 'local'; rootReal: string; rootDisplay: string }
    | { kind: 'bridge'; botId: string; rootDisplay: string } {
    const channel = chat.access(channelId, user.id)
    permissions.requirePerm(user.id, channel, 'use_workbench', '你没有权限访问此频道的代码工作台')
    const effective = chat.effectiveWorkDir(channel)
    if (!effective) fail(400, 'NO_WORK_DIR', 'This channel is not bound to a folder')
    const botId = chat.workspaceBridge(channel)
    if (botId) return { kind: 'bridge', botId, rootDisplay: effective }
    if (!localRunner.enabled) fail(403, 'LOCAL_AGENT_DISABLED', 'Local filesystem access is disabled on this server')
    const rootReal = localRunner.resolveDir(effective)
    return { kind: 'local', rootReal, rootDisplay: rootReal }
  }

  function requireLocalWrite(channelId: string, user: User) {
    const channel = chat.access(channelId, user.id)
    permissions.requirePerm(user.id, channel, 'git_write', '需要 git_write 频道权限才能执行 Git 写操作')
    const target = resolveTarget(channelId, user)
    if (target.kind !== 'local') {
      fail(400, 'REMOTE_GIT_READONLY', 'Git write operations are currently supported on local host workspaces only')
    }
    return target
  }

  app.get('/api/channels/:id/code/tree', async c => {
    const target = resolveTarget(c.req.param('id'), c.get('user'))
    const relQuery = c.req.query('path')?.trim() || ''

    if (target.kind === 'bridge') {
      const normalizedRel = relQuery.replace(/^\/+/, '')
      if (normalizedRel.includes('..') || normalizedRel.includes('\0')) fail(400, 'INVALID_PATH', 'Invalid relative path')
      const remotePath = normalizedRel ? `${target.rootDisplay.replace(/\/+$/, '')}/${normalizedRel}` : target.rootDisplay
      const res = await realtime.listBridgeTree(target.botId, remotePath)
      const entries: CodeTreeEntry[] = res.entries.map(item => ({
        name: item.name,
        path: item.path,
        rel_path: normalizedRel ? normalizedRel + '/' + item.name : item.name,
        kind: item.kind,
        size: item.size,
      }))
      const parentRel = normalizedRel ? (normalizedRel.includes('/') ? normalizedRel.slice(0, normalizedRel.lastIndexOf('/')) : '') : null
      const payload: CodeTreeResponse = {
        root: target.rootDisplay,
        path: res.path || remotePath,
        rel_path: normalizedRel,
        parent_rel: parentRel,
        remote_bot_id: target.botId,
        entries,
      }
      return c.json(payload)
    }

    const dirReal = resolveInsideRoot(target.rootReal, relQuery)
    if (!statSync(dirReal).isDirectory()) fail(400, 'NOT_A_DIRECTORY', 'Requested path is not a directory')
    const raw = readdirSync(dirReal, { withFileTypes: true })
    const entries: CodeTreeEntry[] = []
    for (const item of raw) {
      if (SKIP_DIRS.has(item.name)) continue
      const full = join(dirReal, item.name)
      try {
        const real = realpathSync(full)
        if (!isWithin(real, target.rootReal)) continue
        const info = statSync(real)
        if (info.isDirectory()) {
          entries.push({ name: item.name, path: real, rel_path: toPosix(relative(target.rootReal, real)), kind: 'dir' })
        } else if (info.isFile()) {
          entries.push({ name: item.name, path: real, rel_path: toPosix(relative(target.rootReal, real)), kind: 'file', size: info.size })
        }
      } catch { /* Skip unreadable entries */ }
      if (entries.length >= MAX_TREE_ENTRIES) break
    }
    entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1))
    const relPath = toPosix(relative(target.rootReal, dirReal))
    const up = dirname(dirReal)
    const parentRel = dirReal !== target.rootReal && isWithin(up, target.rootReal)
      ? toPosix(relative(target.rootReal, up))
      : null
    const payload: CodeTreeResponse = {
      root: target.rootReal,
      path: dirReal,
      rel_path: relPath,
      parent_rel: parentRel,
      remote_bot_id: null,
      entries,
    }
    return c.json(payload)
  })

  app.get('/api/channels/:id/code/file', async c => {
    const target = resolveTarget(c.req.param('id'), c.get('user'))
    const relQuery = c.req.query('path')?.trim()
    if (!relQuery) fail(400, 'INVALID_PATH', 'A file path is required')

    if (target.kind === 'bridge') {
      const normalizedRel = relQuery.replace(/^\/+/, '')
      if (normalizedRel.includes('..') || normalizedRel.includes('\0')) fail(400, 'INVALID_PATH', 'Invalid relative path')
      const remotePath = `${target.rootDisplay.replace(/\/+$/, '')}/${normalizedRel}`
      const res = await realtime.readBridgeFile(target.botId, remotePath, MAX_FILE_BYTES)
      const name = basename(remotePath) || 'file'
      const payload: CodeFileResponse = {
        root: target.rootDisplay,
        path: res.path || remotePath,
        rel_path: normalizedRel,
        name,
        size: res.size,
        truncated: res.truncated,
        binary: res.binary,
        language: languageFor(name),
        content: res.content,
      }
      return c.json(payload)
    }

    const fileReal = resolveInsideRoot(target.rootReal, relQuery)
    const fileData = readLocalFile(fileReal, MAX_FILE_BYTES)
    const name = basename(fileReal)
    const payload: CodeFileResponse = {
      root: target.rootReal,
      path: fileReal,
      rel_path: toPosix(relative(target.rootReal, fileReal)),
      name,
      size: fileData.size,
      truncated: fileData.truncated,
      binary: fileData.binary,
      language: languageFor(name),
      content: fileData.content,
    }
    return c.json(payload)
  })

  app.get('/api/channels/:id/git/status', async c => {
    const target = resolveTarget(c.req.param('id'), c.get('user'))
    if (target.kind === 'bridge') {
      const res = await realtime.execBridgeGit(target.botId, target.rootDisplay, 'status')
      if (!res.ok) {
        const empty: GitStatusResponse = {
          is_repo: false, root: target.rootDisplay, branch: null, upstream: null,
          ahead: 0, behind: 0, clean: true, files: [], branches: [],
        }
        return c.json(empty)
      }
      const parsed = parseGitPorcelainV2(res.stdout)
      const payload: GitStatusResponse = {
        is_repo: true,
        root: target.rootDisplay,
        channel_prefix: res.channel_prefix,
        ...parsed,
        clean: parsed.files.length === 0,
        branches: parsed.branch ? [parsed.branch] : [],
      }
      return c.json(payload)
    }

    const repo = await localRepo(target.rootReal)
    if (!repo) {
      const empty: GitStatusResponse = {
        is_repo: false, root: target.rootReal, branch: null, upstream: null,
        ahead: 0, behind: 0, clean: true, files: [], branches: [],
      }
      return c.json(empty)
    }
    const [statusRes, branchRes] = await Promise.all([
      runGit(repo.root, ['-c', 'core.quotePath=false', '--literal-pathspecs', 'status', '--porcelain=v2', '--branch', '-uall', '--', repo.scope]),
      runGit(target.rootReal, ['branch', '--format=%(refname:short)']),
    ])
    if (statusRes.code !== 0) fail(400, 'GIT_ERROR', 'Could not read Git status')
    const parsed = parseGitPorcelainV2(statusRes.stdout)
    const branches = branchRes.code === 0
      ? branchRes.stdout.split(/\r?\n/).map(b => b.trim()).filter(Boolean).slice(0, 100)
      : []
    const payload: GitStatusResponse = {
      is_repo: true,
      root: repo.root,
      channel_prefix: repo.prefix,
      ...parsed,
      clean: parsed.files.length === 0,
      branches,
    }
    return c.json(payload)
  })

  app.get('/api/channels/:id/git/diff', async c => {
    const target = resolveTarget(c.req.param('id'), c.get('user'))
    const filePath = c.req.query('path')?.trim() || null
    const staged = c.req.query('staged') === '1' || c.req.query('staged') === 'true'
    if (filePath && (filePath.includes('\0') || filePath.startsWith('-') || filePath.includes('..'))) {
      fail(400, 'INVALID_PATH', 'Invalid git file path')
    }

    if (target.kind === 'bridge') {
      const res = await realtime.execBridgeGit(target.botId, target.rootDisplay, 'diff', filePath ?? undefined, staged)
      if (!res.ok) fail(400, 'GIT_ERROR', 'Could not read diff on the remote device')
      const truncated = res.stdout.length > MAX_DIFF_BYTES
      const payload: GitDiffResponse = {
        path: filePath, staged,
        diff: truncated ? res.stdout.slice(0, MAX_DIFF_BYTES) : res.stdout,
        truncated,
      }
      return c.json(payload)
    }

    const { root: repoRoot, prefix, scope } = await requireRepo(target.rootReal)
    if (filePath) checkGitPath(filePath, prefix)
    const args = ['-c', 'core.quotePath=false', '--literal-pathspecs', 'diff', '--no-color', '--no-ext-diff', '--no-textconv']
    if (staged) args.push('--cached')
    args.push('--', filePath ?? scope)
    const diffRes = await runGit(repoRoot, args)
    if (diffRes.code !== 0) fail(400, 'GIT_ERROR', 'Could not read Git diff')
    let diff = diffRes.stdout
    let previewTruncated = false

    // Provide a readable unified diff preview for untracked new files.
    if (!diff && !staged && filePath) {
      try {
        if (!await isUntracked(repoRoot, filePath)) return c.json({ path: filePath, staged, diff, truncated: false })
        const candidate = resolveInsideRoot(target.rootReal, filePath.slice(prefix.length))
        const file = readLocalFile(candidate, 128 * 1024)
        if (file.binary) {
          diff = `--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1 @@\n+[Binary file, ${file.size} bytes]\n`
        } else {
          previewTruncated = file.truncated
          const lines = file.content.replace(/\n$/, '').split('\n')
          diff = `--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(l => '+' + l).join('\n')}\n`
        }
      } catch { /* Ignore */ }
    }
    const truncated = previewTruncated || diff.length > MAX_DIFF_BYTES
    const payload: GitDiffResponse = {
      path: filePath,
      staged,
      diff: truncated ? diff.slice(0, MAX_DIFF_BYTES) : diff,
      truncated,
    }
    return c.json(payload)
  })

  app.post('/api/channels/:id/git/stage', async c => {
    const target = requireLocalWrite(c.req.param('id'), c.get('user'))
    const input = await body(c, gitStageSchema)
    const { root, prefix, scope } = await requireRepo(target.rootReal)
    if (!input.all && !input.paths?.length) fail(400, 'INVALID_PATH', 'Select paths or explicitly request all changes')
    for (const path of input.paths ?? []) checkGitPath(path, prefix)
    const paths = input.all ? [scope] : input.paths!
    const operation = input.unstage ? ['reset', 'HEAD'] : ['add', '-A']
    const res = await runGit(root, ['--literal-pathspecs', ...operation, '--', ...paths])
    if (res.code !== 0) fail(400, 'GIT_ERROR', res.stderr.trim() || 'Failed to update staged changes')
    return c.json({ ok: true as const })
  })

  app.post('/api/channels/:id/git/commit', async c => {
    const user = c.get('user')
    const target = requireLocalWrite(c.req.param('id'), user)
    const input = await body(c, gitCommitSchema)
    const { root: repoRoot, prefix, scope } = await requireRepo(target.rootReal)
    // A commit uses the entire index. Don't silently commit staged changes hidden from this channel.
    if (prefix) {
      const staged = await runGit(repoRoot, ['diff', '--cached', '--name-only', '--no-renames', '-z'])
      if (staged.code !== 0 || staged.stdout.split('\0').some(path => path && !path.startsWith(prefix))) {
        fail(409, 'OUTSIDE_STAGED_CHANGES', '请从仓库根目录处理频道目录外的暂存改动后再提交。')
      }
    }
    if (input.stage_all) {
      const addRes = await runGit(repoRoot, ['--literal-pathspecs', 'add', '-A', '--', scope])
      if (addRes.code !== 0) fail(400, 'GIT_ERROR', addRes.stderr.trim() || 'git add failed')
    }
    const authorName = user.display_name || user.username
    const authorEmail = `${user.username}@chlorim.local`
    const commitRes = await runGit(repoRoot, ['commit', '-m', input.message], 15_000, {
      GIT_AUTHOR_NAME: authorName,
      GIT_AUTHOR_EMAIL: authorEmail,
      GIT_COMMITTER_NAME: authorName,
      GIT_COMMITTER_EMAIL: authorEmail,
    })
    if (commitRes.code !== 0) {
      fail(400, 'GIT_COMMIT_FAILED', (commitRes.stderr || commitRes.stdout).trim().slice(0, 500) || 'Nothing to commit')
    }
    const hashRes = await runGit(repoRoot, ['rev-parse', '--short', 'HEAD'])
    const summary = commitRes.stdout.trim().split('\n')[0]?.slice(0, 500) || input.message.split('\n')[0]
    audit.record(user.id, 'git.commit', 'channel', c.req.param('id'), `Git Commit ${hashRes.stdout.trim()}: ${input.message.split('\n')[0]}`)
    return c.json({ ok: true as const, hash: hashRes.stdout.trim(), summary })
  })

  app.post('/api/channels/:id/git/checkout', async c => {
    const target = requireLocalWrite(c.req.param('id'), c.get('user'))
    const input = await body(c, gitCheckoutSchema)
    const { root: repoRoot } = await requireRepo(target.rootReal)
    const args = input.create ? ['checkout', '-b', input.branch] : ['checkout', input.branch]
    const res = await runGit(repoRoot, args)
    if (res.code !== 0) fail(400, 'GIT_CHECKOUT_FAILED', (res.stderr || res.stdout).trim().slice(0, 500) || 'Failed to switch branch')
    audit.record(c.get('user').id, 'git.checkout', 'channel', c.req.param('id'), `Git 切换分支 ${input.branch}${input.create ? ' (新建)' : ''}`)
    return c.json({ ok: true as const })
  })

  app.post('/api/channels/:id/git/discard', async c => {
    const target = requireLocalWrite(c.req.param('id'), c.get('user'))
    const input = await body(c, gitDiscardSchema)
    const { root, prefix } = await requireRepo(target.rootReal)
    checkGitPath(input.path, prefix)
    const tracked = await runGit(root, ['--literal-pathspecs', 'ls-files', '-z', '--', input.path])
    if (tracked.code === 0 && tracked.stdout.split('\0').includes(input.path)) {
      const res = await runGit(root, ['--literal-pathspecs', 'checkout', '--', input.path])
      if (res.code !== 0) fail(400, 'GIT_ERROR', res.stderr.trim() || 'Failed to discard file changes')
    } else {
      if (!await isUntracked(root, input.path)) fail(400, 'INVALID_PATH', 'Expected an untracked file')
      const candidate = resolve(root, input.path)
      if (!isWithin(realpathSync(dirname(candidate)), target.rootReal) || !lstatSync(candidate).isFile()) {
        fail(400, 'INVALID_PATH', 'Refusing to delete non-regular file or path outside workspace')
      }
      rmSync(candidate)
    }
    audit.record(c.get('user').id, 'git.discard', 'channel', c.req.param('id'), `Git 丢弃文件改动: ${input.path}`)
    return c.json({ ok: true as const })
  })
}
