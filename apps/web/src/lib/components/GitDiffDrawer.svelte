<script lang="ts">
  import { untrack } from 'svelte'
  import { Check, GitBranch, GitCommitHorizontal, Minus, Plus, Quote, RefreshCw, RotateCcw } from 'lucide-svelte'
  import type { Channel, GitDiffResponse, GitFileStatus, GitStatusResponse } from '@chiorim/shared'
  import {
    checkoutGitBranch, commitGit, discardGitFile, errorText, getGitDiff, getGitStatus, stageGitFiles,
  } from '$lib/api'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace, channel }: { workspace: Workspace; channel: Channel } = $props()

  const isAdmin = $derived(workspace.user?.is_admin ?? false)
  let status = $state<GitStatusResponse | null>(null)
  let diffData = $state<GitDiffResponse | null>(null)
  let selectedPath = $state<string | null>(null)
  let selectedStaged = $state(false)
  let loading = $state(false)
  let diffLoading = $state(false)
  let busy = $state(false)
  let error = $state('')
  let commitMsg = $state('')
  let newBranchOpen = $state(false)
  let newBranchName = $state('')
  let lastChannelId = ''

  const stagedFiles = $derived((status?.files ?? []).filter(f => f.staged))
  const unstagedFiles = $derived((status?.files ?? []).filter(f => f.unstaged || f.untracked))
  const diffLines = $derived((diffData?.diff ?? '').split('\n'))

  async function refresh(keepSelection = true) {
    loading = true
    error = ''
    try {
      const next = await getGitStatus(channel.id)
      status = next
      if (!next.is_repo) {
        selectedPath = null
        diffData = null
      } else if (keepSelection && selectedPath && next.files.some(f => f.path === selectedPath)) {
        await loadDiff(selectedPath, selectedStaged)
      } else if (next.files.length) {
        const first = next.files[0]
        await loadDiff(first.path, first.staged && !first.unstaged)
      } else {
        selectedPath = null
        diffData = null
      }
    } catch (failure) {
      error = errorText(failure)
      status = null
    } finally { loading = false }
  }

  async function loadDiff(path: string | null, staged = false) {
    selectedPath = path
    selectedStaged = staged
    diffLoading = true
    try {
      diffData = await getGitDiff(channel.id, path, staged)
    } catch (failure) {
      error = errorText(failure)
      diffData = null
    } finally { diffLoading = false }
  }

  async function toggleStage(file: GitFileStatus, unstage: boolean) {
    busy = true
    error = ''
    try {
      await stageGitFiles(channel.id, { paths: [file.path], unstage })
      await refresh(true)
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }

  async function stageAll(unstage: boolean) {
    busy = true
    error = ''
    try {
      await stageGitFiles(channel.id, { all: true, unstage })
      await refresh(true)
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }

  async function discard(file: GitFileStatus) {
    const ok = await workspace.confirm({
      title: `丢弃改动 · ${file.path}`,
      description: file.untracked ? '将永久删除该未跟踪文件，无法恢复。' : '将把该文件还原到上次提交的状态。',
      confirmLabel: '确认丢弃',
      danger: true,
    })
    if (!ok) return
    busy = true
    error = ''
    try {
      await discardGitFile(channel.id, file.path)
      workspace.toast(`已还原 ${file.path}`, 'info')
      await refresh(false)
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }

  async function submitCommit(stageAllFirst: boolean) {
    if (!commitMsg.trim()) return
    busy = true
    error = ''
    try {
      const res = await commitGit(channel.id, commitMsg.trim(), stageAllFirst)
      commitMsg = ''
      workspace.toast(`已提交 ${res.hash}`, 'success')
      await refresh(false)
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }

  async function switchBranch(branch: string, create = false) {
    if (!branch.trim() || branch === status?.branch) return
    busy = true
    error = ''
    try {
      await checkoutGitBranch(channel.id, branch.trim(), create)
      newBranchOpen = false
      newBranchName = ''
      workspace.toast(`已切换到分支 ${branch.trim()}`, 'success')
      await refresh(false)
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }

  function quoteDiff() {
    if (!diffData?.diff) return
    const label = diffData.path ? `${diffData.path}${diffData.staged ? ' (staged)' : ''}` : 'git diff'
    const trimmed = diffData.diff.slice(0, 6000)
    workspace.appendDraft(channel.id, workspace.threadId, `请帮我 Review \`${label}\` 的改动：\n\`\`\`diff\n${trimmed}\n\`\`\`\n`)
    workspace.toast('已引用 Diff 到输入框', 'success')
  }

  function badgeFor(file: GitFileStatus, stagedView: boolean) {
    if (file.untracked) return '?'
    return stagedView ? file.index_status : file.worktree_status
  }

  $effect(() => {
    const id = channel.id
    if (id !== lastChannelId) {
      lastChannelId = id
      untrack(() => { void refresh(false) })
    }
  })
</script>

<div class="wb-shell">
  <div class="wb-bar">
    <span class="wb-branch">
      <GitBranch size={13} />
      {#if isAdmin && status?.is_repo && status.branches.length > 1}
        <select aria-label="切换分支" value={status.branch ?? ''} disabled={busy}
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
    {#if isAdmin && status?.is_repo}
      <button type="button" class="button quiet compact" onclick={() => { newBranchOpen = !newBranchOpen }}>
        <Plus size={12} /> 新分支
      </button>
    {/if}
    <button type="button" class="icon-button" title="刷新 Git 状态" aria-label="刷新 Git 状态" disabled={loading} onclick={() => void refresh(true)}>
      <RefreshCw size={13} />
    </button>
  </div>

  {#if newBranchOpen}
    <form class="wb-inline-form" onsubmit={(e) => { e.preventDefault(); void switchBranch(newBranchName, true) }}>
      <input bind:value={newBranchName} placeholder="新分支名，如 feat/workbench" required />
      <button type="submit" class="button primary compact" disabled={busy || !newBranchName.trim()}>创建</button>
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
      <div class="wb-git-files">
        {#if stagedFiles.length}
          <div class="wb-git-sec-head">
            <span>已暂存 ({stagedFiles.length})</span>
            {#if isAdmin}
              <button type="button" class="button quiet compact" disabled={busy} onclick={() => void stageAll(true)}>全部取消</button>
            {/if}
          </div>
          {#each stagedFiles as f ('s:' + f.path)}
            <div class="wb-git-row" class:active={selectedPath === f.path && selectedStaged}>
              <button type="button" class="wb-git-pick truncate" onclick={() => void loadDiff(f.path, true)}>
                <span class="wb-git-badge staged">{badgeFor(f, true)}</span>
                <span class="truncate">{f.path}</span>
              </button>
              {#if isAdmin}
                <button type="button" class="icon-button" title="取消暂存" aria-label="取消暂存" disabled={busy} onclick={() => void toggleStage(f, true)}>
                  <Minus size={12} />
                </button>
              {/if}
            </div>
          {/each}
        {/if}

        {#if unstagedFiles.length}
          <div class="wb-git-sec-head">
            <span>未暂存 ({unstagedFiles.length})</span>
            {#if isAdmin}
              <button type="button" class="button quiet compact" disabled={busy} onclick={() => void stageAll(false)}>全部暂存</button>
            {/if}
          </div>
          {#each unstagedFiles as f ('u:' + f.path)}
            <div class="wb-git-row" class:active={selectedPath === f.path && !selectedStaged}>
              <button type="button" class="wb-git-pick truncate" onclick={() => void loadDiff(f.path, false)}>
                <span class="wb-git-badge" class:untracked={f.untracked}>{badgeFor(f, false)}</span>
                <span class="truncate">{f.path}</span>
              </button>
              {#if isAdmin}
                <button type="button" class="icon-button" title="暂存" aria-label="暂存" disabled={busy} onclick={() => void toggleStage(f, false)}>
                  <Plus size={12} />
                </button>
                <button type="button" class="icon-button danger-on-hover" title="丢弃改动" aria-label="丢弃改动" disabled={busy} onclick={() => void discard(f)}>
                  <RotateCcw size={12} />
                </button>
              {/if}
            </div>
          {/each}
        {/if}
      </div>

      <div class="wb-diff-box">
        <div class="wb-diff-head">
          <span class="truncate">{selectedPath ?? '全部改动'}{selectedStaged ? '（已暂存）' : ''}</span>
          {#if diffData?.diff}
            <button type="button" class="button quiet compact" onclick={quoteDiff}><Quote size={12} /> 引用 Review</button>
          {/if}
        </div>
        {#if diffLoading}
          <div class="feed-status"><span class="spinner"></span> 加载 Diff…</div>
        {:else if !diffData?.diff}
          <div class="feed-status">无文本差异</div>
        {:else}
          <pre class="wb-diff-pre">{#each diffLines as line, idx (idx)}<span
            class="wb-diff-line"
            class:add={line.startsWith('+') && !line.startsWith('+++')}
            class:del={line.startsWith('-') && !line.startsWith('---')}
            class:hunk={line.startsWith('@@')}
            class:meta={line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('+++') || line.startsWith('---')}>{line}</span>{'\n'}{/each}</pre>
        {/if}
      </div>

      {#if isAdmin}
        <form class="wb-commit-box" onsubmit={(e) => { e.preventDefault(); void submitCommit(stagedFiles.length === 0) }}>
          <textarea bind:value={commitMsg} rows="2" placeholder="输入 Commit Message…"></textarea>
          <div class="wb-commit-actions">
            {#if stagedFiles.length}
              <button type="submit" class="button primary compact" disabled={busy || !commitMsg.trim()}>
                <Check size={12} /> 提交已暂存 ({stagedFiles.length})
              </button>
            {/if}
            <button type="button" class="button compact" disabled={busy || !commitMsg.trim()} onclick={() => void submitCommit(true)}>
              <GitCommitHorizontal size={12} /> 全部暂存并提交
            </button>
          </div>
        </form>
      {/if}
    {/if}
  {/if}
</div>
