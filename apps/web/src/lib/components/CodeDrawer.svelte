<script lang="ts">
  import { untrack } from 'svelte'
  import { ArrowLeft, ArrowUp, Code2, Copy, FileText, Folder, Quote, RefreshCw, Search } from 'lucide-svelte'
  import type { Channel, CodeFileResponse, CodeTreeResponse } from '@chiorim/shared'
  import { copyText, errorText, getCodeFile, getCodeTree } from '$lib/api'
  import { formatSize } from '$lib/format'
  import { highlightCodeLines } from '$lib/markdown'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace, channel }: { workspace: Workspace; channel: Channel } = $props()

  let tree = $state<CodeTreeResponse | null>(null)
  let file = $state<CodeFileResponse | null>(null)
  let loading = $state(false)
  let error = $state('')
  let filter = $state('')
  let selStart = $state<number | null>(null)
  let selEnd = $state<number | null>(null)
  let lastChannelId = ''

  const filteredEntries = $derived.by(() => {
    const list = tree?.entries ?? []
    const q = filter.trim().toLowerCase()
    return q ? list.filter(e => e.name.toLowerCase().includes(q)) : list
  })

  const highlightedLines = $derived.by(() => {
    if (!file || file.binary) return []
    return highlightCodeLines(file.content, file.language)
  })

  const rangeMin = $derived(selStart !== null && selEnd !== null ? Math.min(selStart, selEnd) : selStart)
  const rangeMax = $derived(selStart !== null && selEnd !== null ? Math.max(selStart, selEnd) : selStart)

  async function loadTree(relPath = '') {
    loading = true
    error = ''
    file = null
    selStart = null
    selEnd = null
    try {
      tree = await getCodeTree(channel.id, relPath)
    } catch (failure) {
      error = errorText(failure)
      tree = null
    } finally { loading = false }
  }

  async function openFile(relPath: string) {
    loading = true
    error = ''
    selStart = null
    selEnd = null
    try {
      file = await getCodeFile(channel.id, relPath)
    } catch (failure) {
      error = errorText(failure)
    } finally { loading = false }
  }

  function clickLine(lineNum: number, shift: boolean) {
    if (shift && selStart !== null) {
      selEnd = lineNum
    } else if (selStart === lineNum && (selEnd === null || selEnd === lineNum)) {
      selStart = null
      selEnd = null
    } else {
      selStart = lineNum
      selEnd = lineNum
    }
  }

  function quoteToComposer() {
    if (!file) return
    const startLine = rangeMin ?? 1
    const endLine = rangeMax ?? Math.min(file.content.split('\n').length, startLine + 14)
    const rawLines = file.content.split('\n').slice(startLine - 1, endLine)
    const snippet = rawLines.join('\n').slice(0, 8000)
    workspace.addCodeQuoteToDraft(channel.id, workspace.threadId, {
      type: 'code_quote',
      rel_path: file.rel_path,
      start_line: startLine,
      end_line: endLine,
      language: file.language || 'plaintext',
      snippet,
    })
    const ref = startLine === endLine ? `${file.rel_path}#L${startLine}` : `${file.rel_path}#L${startLine}-L${endLine}`
    workspace.toast(`已添加代码评审引用卡 ${ref} 到输入框`, 'success')
  }

  $effect(() => {
    const id = channel.id
    if (id !== lastChannelId) {
      lastChannelId = id
      filter = ''
      untrack(() => { void loadTree('') })
    }
  })

  $effect(() => {
    const jump = workspace.codeJumpTarget
    if (!jump) return
    workspace.codeJumpTarget = null
    untrack(() => {
      void openFile(jump.relPath).then(() => {
        if (jump.startLine) {
          selStart = jump.startLine
          selEnd = jump.endLine ?? jump.startLine
        }
      })
    })
  })
</script>

<div class="wb-shell">
  {#if file}
    <div class="wb-bar">
      <button type="button" class="button quiet compact" onclick={() => { file = null; selStart = null; selEnd = null }}>
        <ArrowLeft size={13} /> 返回
      </button>
      <span class="wb-path truncate" title={file.rel_path}>{file.rel_path}</span>
      <button type="button" class="icon-button" title="复制相对路径" aria-label="复制相对路径"
        onclick={() => void copyText(file!.rel_path).then(() => workspace.toast('已复制路径', 'success'))}>
        <Copy size={13} />
      </button>
      <button type="button" class="button primary compact" onclick={quoteToComposer} title="引用文件或选中行到聊天输入框">
        <Quote size={12} /> {rangeMin !== null ? (rangeMin === rangeMax ? `引用 L${rangeMin}` : `引用 L${rangeMin}-${rangeMax}`) : '引用'}
      </button>
    </div>

    <div class="wb-meta">
      <span>{formatSize(file.size)} · {file.language}</span>
      {#if !file.binary}<span>点击行号选中（Shift 多选）</span>{/if}
      {#if file.truncated}<span class="danger-text">仅预览前 512 KiB</span>{/if}
    </div>

    {#if file.binary}
      <div class="feed-status">二进制文件（{formatSize(file.size)}），不支持文本预览</div>
    {:else}
      <div class="wb-code-scroll">
        <table class="wb-code-table">
          <tbody>
            {#each highlightedLines as html, idx (idx)}
              {@const ln = idx + 1}
              {@const selected = rangeMin !== null && rangeMax !== null && ln >= rangeMin && ln <= rangeMax}
              <tr class:selected>
                <td class="wb-ln">
                  <button type="button" onclick={(e) => clickLine(ln, e.shiftKey)}>{ln}</button>
                </td>
                <td class="wb-code-line"><code>{@html html || ' '}</code></td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {:else}
    <div class="wb-bar">
      {#if tree && tree.parent_rel !== null}
        <button type="button" class="button quiet compact" disabled={loading} onclick={() => void loadTree(tree?.parent_rel ?? '')}>
          <ArrowUp size={13} /> 上一级
        </button>
      {/if}
      <span class="wb-path truncate" title={tree?.path || channel.effective_work_dir || ''}>
        <Code2 size={12} /> {tree?.rel_path || '/'}
      </span>
      <button type="button" class="icon-button" title="刷新目录" aria-label="刷新目录" disabled={loading} onclick={() => void loadTree(tree?.rel_path ?? '')}>
        <RefreshCw size={13} />
      </button>
    </div>

    <div class="wb-filter">
      <Search size={13} />
      <input bind:value={filter} placeholder="筛选当前目录文件…" />
    </div>

    {#if loading}
      <div class="feed-status"><span class="spinner"></span> 读取目录…</div>
    {:else if error}
      <div class="feed-status danger-text">{error}</div>
    {:else if !filteredEntries.length}
      <div class="feed-status">目录为空或无匹配项</div>
    {:else}
      <div class="wb-tree-list">
        {#each filteredEntries as item (item.path)}
          <button type="button" class="wb-tree-row" onclick={() => item.kind === 'dir' ? void loadTree(item.rel_path) : void openFile(item.rel_path)}>
            {#if item.kind === 'dir'}
              <Folder size={14} class="wb-dir-icon" />
            {:else}
              <FileText size={14} class="wb-file-icon" />
            {/if}
            <span class="truncate">{item.name}</span>
            {#if item.kind === 'file' && item.size !== undefined}
              <small>{formatSize(item.size)}</small>
            {/if}
          </button>
        {/each}
      </div>
    {/if}
  {/if}
</div>
