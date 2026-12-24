<script lang="ts">
  import { onDestroy, untrack } from 'svelte'
  import type { WorkbenchSession } from '$lib/stores/workbench-session.svelte'
  import DiffPreview from './DiffPreview.svelte'
  import { channelFilePath } from '$lib/workbench'
  import { Check, ChevronDown, GitBranch, GitCommitHorizontal, Minus, Plus, RefreshCw, RotateCcw } from 'lucide-svelte'
  import type { Channel, GitDiffResponse, GitFileStatus, GitStatusResponse } from '@chiorim/shared'
  import {
    checkoutGitBranch, commitGit, discardGitFile, errorText, getCodeFile, getGitDiff, getGitStatus, stageGitFiles,
  } from '$lib/api'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace, channel, onDraft }: { workspace: Workspace; channel: Channel; onDraft: () => void } = $props()

  const canWrite = $derived(!workspace.remoteHost && workspace.hasPerm('git_write', channel))
  let status = $state.raw<GitStatusResponse | null>(null)
  let diffData = $state.raw<GitDiffResponse | null>(null)
  const session = $derived(workspace.workbench)
  let loading = $state(false)
  let diffLoading = $state(false)
  const busy = $derived(session.writing)
  let error = $state('')
  let newBranchOpen = $state(false)
  let newBranchName = $state('')
  let query = $state('')
  let collapsed = $state(false)
  let statusRequest: AbortController | undefined
  let diffRequest: AbortController | undefined
  let disposed = false
  const stagedFiles = $derived((status?.files ?? []).filter(file => file.staged))
  const groups = $derived([
    { title: '已暂存', staged: true, files: stagedFiles },
    { title: '未暂存', staged: false, files: (status?.files ?? []).filter(file => file.unstaged && !file.untracked) },
    { title: '未跟踪', staged: false, files: (status?.files ?? []).filter(file => file.untracked) },
  ])
  const filtered = $derived(groups.map(group => ({ ...group,
    files: group.files.filter(file => file.path.toLowerCase().includes(query.trim().toLowerCase())),
  })).filter(group => group.files.length))
  const sourcePath = $derived(session.gitPath ? channelFilePath(session.gitPath, status?.channel_prefix) : null)

  $effect(() => {
    // A write may have finished while this panel was closed and reopened.
    void session.revision
    untrack(() => { void refresh() })
  })
  onDestroy(() => {
    disposed = true
    statusRequest?.abort()
    diffRequest?.abort()
  })

  async function refresh(keepSelection = true) {
    if (disposed) return
    statusRequest?.abort()
    diffRequest?.abort()
    const request = new AbortController()
    statusRequest = request
    loading = true
    diffLoading = false
    diffData = null
    error = ''
    try {
      const next = await getGitStatus(channel.id, request.signal)
      if (request.signal.aborted) return
      status = next
      const previous = keepSelection && next.files.find(file => file.path === session.gitPath)
      const file = previous || next.files[0]
      if (file && next.is_repo) {
        const staged = file.staged && (!file.unstaged || Boolean(previous && session.staged))
        void loadDiff(file, staged)
      } else session.gitPath = null
    } catch (failure) {
      if (request.signal.aborted) return
      error = errorText(failure)
      status = null
    } finally { if (!request.signal.aborted) loading = false }
  }

  async function loadDiff(file: GitFileStatus, staged: boolean) {
    diffRequest?.abort()
    const request = new AbortController()
    diffRequest = request
    session.gitPath = file.path
    session.staged = staged
    diffLoading = true
    diffData = null
    error = ''
    try {
      const data = await getGitDiff(channel.id, file.path, staged, request.signal)
      if (request.signal.aborted) return
      // Git omits untracked files. Only read a file explicitly listed in this
      // channel's status, through the same bounded source preview API.
      if (file.untracked && !data.diff && sourcePath) {
        const preview = await getCodeFile(channel.id, sourcePath, request.signal)
        if (request.signal.aborted) return
        const lines = preview.content.replace(/\n$/, '').split('\n')
        data.diff = preview.binary ? '[二进制文件]' : [
          '--- /dev/null', '+++ b/' + file.path, '@@ -0,0 +1,' + lines.length + ' @@',
          ...lines.map(line => '+' + line),
        ].join('\n')
        data.truncated = preview.truncated
      }
      diffData = data
    } catch (failure) {
      if (!request.signal.aborted) error = errorText(failure)
    } finally { if (!request.signal.aborted) diffLoading = false }
  }

  async function write(action: (target: WorkbenchSession) => Promise<unknown>, keepSelection = false) {
    if (disposed || busy || loading || !canWrite) return
    const target = session
    target.writing = true
    error = ''
    try {
      await action(target)
      await refresh(keepSelection)
    } catch (failure) {
      if (disposed) workspace.report(failure)
      else error = errorText(failure)
    } finally {
      target.writing = false
      if (disposed) target.revision++
    }
  }

  function toggleStage(file: GitFileStatus, unstage: boolean) {
    return write(async target => {
      await stageGitFiles(channel.id, { paths: [file.path], unstage })
      target.gitPath = file.path
      target.staged = !unstage
    }, true)
  }

  function stageAll(unstage: boolean) {
    return write(() => stageGitFiles(channel.id, { all: true, unstage }), true)
  }

  async function discard(file: GitFileStatus) {
    const ok = await workspace.confirm({
      title: '丢弃改动 · ' + file.path,
      description: file.untracked ? '将永久删除该未跟踪文件，无法恢复。' : '将丢弃此文件未暂存的改动，保留已暂存内容。',
      confirmLabel: '确认丢弃',
      danger: true,
    })
    if (ok) await write(async () => {
      await discardGitFile(channel.id, file.path)
      workspace.toast('已丢弃 ' + file.path + ' 的改动', 'info')
    })
  }

  function submitCommit(stageAllFirst: boolean) {
    if (!session.commit.trim()) return
    return write(async target => {
      const message = target.commit
      const res = await commitGit(channel.id, message.trim(), stageAllFirst)
      if (target.commit === message) target.commit = ''
      workspace.toast('已提交 ' + res.hash, 'success')
    })
  }

  function switchBranch(branch: string, create = false) {
    if (!branch.trim() || branch === status?.branch) return
    return write(async () => {
      await checkoutGitBranch(channel.id, branch.trim(), create)
      newBranchOpen = false
      newBranchName = ''
      workspace.toast('已切换到分支 ' + branch.trim(), 'success')
    })
  }
</script>

<div class="wb-shell">
  <div class="wb-bar">
    <span class="wb-branch">
      <GitBranch size={13} />
      {#if workspace.remoteHost}<small>远程只读</small>{/if}
      {#if canWrite && status?.is_repo && status.branches.length > 1}
        <select aria-label="切换分支" value={status.branch ?? ''} disabled={busy || loading}
          onchange={(e) => void switchBranch(e.currentTarget.value, false)}>
          {#each status.branches as br (br)}
            <option value={br}>{br}</option>
          {/each}
        </select>
      {:else}
        <strong>{status?.branch ?? 'Git'}</strong>
      {/if}
      {#if status && (status.ahead > 0 || status.behind > 0)}
        <small>↑{status.ahead} ↓{status.behind}</small>
      {/if}
    </span>
    {#if canWrite && status?.is_repo}
      <button type="button" class="button quiet compact" onclick={() => { newBranchOpen = !newBranchOpen }}>
        <Plus size={12} /> 新分支
      </button>
    {/if}
    <button type="button" class="icon-button" title="刷新 Git 状态" aria-label="刷新 Git 状态" disabled={loading || busy} onclick={() => void refresh(true)}>
      <RefreshCw size={13} />
    </button>
  </div>

  {#if newBranchOpen && canWrite}
    <form class="wb-inline-form" onsubmit={(e) => { e.preventDefault(); void switchBranch(newBranchName, true) }}>
      <input bind:value={newBranchName} placeholder="新分支名，如 feat/workbench" required />
      <button type="submit" class="button primary compact" disabled={busy || loading || !newBranchName.trim()}>创建</button>
    </form>
  {/if}

  {#if error}<p class="form-error wb-error">{error}</p>{/if}

  {#if loading && !status}
    <div class="feed-status"><span class="spinner"></span> 检查仓库状态…</div>
  {:else if status && !status.is_repo}
    <div class="feed-status">当前频道目录不是 Git 仓库</div>
  {:else if status}
    {#if status.clean}
      <div class="feed-status">工作区干净，暂无未提交改动</div>
    {:else}
      <div class="wb-filter">
        <button type="button" class="button quiet compact" aria-expanded={!collapsed} onclick={() => { collapsed = !collapsed }}>
          <ChevronDown size={14} /> {status.files.length} 个文件
        </button>
        {#if !collapsed}
          <input type="search" bind:value={query} placeholder="筛选改动…" aria-label="筛选改动" />
          {#if canWrite && !query && status.files.some(file => file.unstaged || file.untracked)}
            <button type="button" class="button quiet compact" disabled={busy || loading} onclick={() => void stageAll(false)}>全部暂存</button>
          {/if}
        {/if}
      </div>
      {#if !collapsed}
        <div class="wb-git-files">
          {#each filtered as group (group.title)}
            <div class="wb-git-sec-head">
              <span>{group.title} ({group.files.length})</span>
              {#if canWrite && group.staged && !query}
                <button type="button" class="button quiet compact" disabled={busy || loading} onclick={() => void stageAll(true)}>全部取消</button>
              {/if}
            </div>
            {#each group.files as file (file.path)}
              {@const active = session.gitPath === file.path && session.staged === group.staged}
              <div class="wb-git-row" class:active>
                <button type="button" class="wb-git-pick truncate" aria-pressed={active} title={file.path} disabled={loading || busy}
                  onclick={() => void loadDiff(file, group.staged)}>
                  <span class="wb-git-badge" class:staged={group.staged} class:untracked={file.untracked}>
                    {file.untracked ? '?' : group.staged ? file.index_status : file.worktree_status}
                  </span>
                  <span class="truncate">{file.path}</span>
                </button>
                {#if canWrite}
                  <button type="button" class="icon-button" title={group.staged ? '取消暂存' : '暂存'} aria-label={group.staged ? '取消暂存' : '暂存'}
                    disabled={busy || loading} onclick={() => void toggleStage(file, group.staged)}>
                    {#if group.staged}<Minus size={13} />{:else}<Plus size={13} />{/if}
                  </button>
                  {#if !group.staged}
                    <button type="button" class="icon-button danger-on-hover" title="丢弃改动" aria-label="丢弃改动" disabled={busy || loading} onclick={() => void discard(file)}>
                      <RotateCcw size={12} />
                    </button>
                  {/if}
                {/if}
              </div>
            {/each}
          {:else}<div class="feed-status">没有匹配的文件</div>{/each}
        </div>
      {/if}
      <div class="wb-diff-box">
        {#if diffLoading || loading}
          <div class="feed-status"><span class="spinner"></span> 加载 Diff…</div>
        {:else if diffData}
          {#key diffData}
            <DiffPreview {workspace} diff={diffData} {onDraft}
              sourcePath={status.files.find(file => file.path === session.gitPath)?.worktree_status === 'D' ? null : sourcePath} />
          {/key}
        {/if}
      </div>

      {#if canWrite}
        <form class="wb-commit-box" onsubmit={(e) => { e.preventDefault(); void submitCommit(stagedFiles.length === 0) }}>
          <textarea bind:value={session.commit} rows="2" placeholder="输入 Commit Message…"></textarea>
          <div class="wb-commit-actions">
            {#if stagedFiles.length}
              <button type="submit" class="button primary compact" disabled={busy || loading || !session.commit.trim()}>
                <Check size={12} /> 提交已暂存 ({stagedFiles.length})
              </button>
            {/if}
            <button type="button" class="button compact" disabled={busy || loading || !session.commit.trim()} onclick={() => void submitCommit(true)}>
              <GitCommitHorizontal size={12} /> 全部暂存并提交
            </button>
          </div>
        </form>
      {/if}
    {/if}
  {/if}
</div>
