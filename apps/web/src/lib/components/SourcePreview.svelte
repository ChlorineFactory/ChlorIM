<script lang="ts">
  import { tick } from 'svelte'
  import { Copy, RefreshCw, Search } from 'lucide-svelte'
  import type { CodeFileResponse, CodeQuoteBlock } from '@chiorim/shared'
  import { copyText, errorText, getCodeFile } from '$lib/api'
  import { formatSize } from '$lib/format'
  import { highlightCodeLines } from '$lib/markdown'
  import { lineRange } from '$lib/workbench'
  import type { SourceTab } from '$lib/stores/workbench-session.svelte'
  import type { Workspace } from '$lib/stores/workspace.svelte'
  import LineViewport from './LineViewport.svelte'
  import ReviewDraft from './ReviewDraft.svelte'

  let { workspace, channelId, tab, onDraft }: {
    workspace: Workspace; channelId: string; tab: SourceTab; onDraft: () => void
  } = $props()
  let file = $state.raw<CodeFileResponse>()
  let view = $state<LineViewport>()
  let error = $state('')
  let notice = $state('')
  let term = $state('')
  let revision = $state(0)
  let extending = $state(false)
  const lines = $derived(file?.content.replace(/\r?\n$/, '').split(/\r?\n/) ?? [])
  const html = $derived(file && !file.binary && file.content.length < 120_000 && lines.length < 5000
    ? highlightCodeLines(file.content, file.language) : null)
  const start = $derived(Math.min(tab.start ?? 1, tab.end ?? tab.start ?? 1))
  const end = $derived(Math.max(tab.start ?? 1, tab.end ?? tab.start ?? Math.min(15, lines.length)))
  const source = $derived.by((): CodeQuoteBlock | undefined => {
    if (!file?.content || file.binary || end > lines.length) return
    return { type: 'code_quote', rel_path: file.rel_path, start_line: start, end_line: end,
      language: file.language, snippet: lines.slice(start - 1, end).join('\n') }
  })

  $effect(() => {
    const controller = new AbortController()
    void revision
    file = undefined
    error = notice = ''
    void getCodeFile(channelId, tab.path, controller.signal).then(async result => {
      if (controller.signal.aborted) return
      file = result
      await tick()
      if (!controller.signal.aborted && tab.start && (!tab.scroll || end > lines.length)) showSelection()
    }).catch(failure => { if (!controller.signal.aborted) error = errorText(failure) })
    return () => controller.abort()
  })

  export function showSelection() {
    if (!tab.start || !file || !view) return
    if (end > lines.length) {
      notice = '引用行超出当前预览范围，文件可能已变更或被截断。'
      tab.start = tab.end = null
      return
    }
    notice = ''
    view.reveal(start - 1)
  }

  function select(line: number, shift: boolean) {
    notice = ''
    if ((shift || extending) && tab.start) tab.end = line
    else {
      tab.start = tab.start === line && !tab.end ? null : line
      tab.end = null
    }
    extending = false
  }

  function jump() {
    const value = term.trim()
    if (!value) return
    const range = lineRange(value, lines.length)
    if (range) {
      tab.start = range.start
      tab.end = range.end
    } else if (/^#?L?\d/i.test(value)) {
      notice = '请输入 1 到 ' + lines.length + ' 之间的行号或范围，如 2-8。'
      return
    } else {
      const q = value.toLowerCase()
      const found = lines.findIndex((line, i) => i >= (tab.end ?? tab.start ?? 0) && line.toLowerCase().includes(q))
      const index = found < 0 ? lines.findIndex(line => line.toLowerCase().includes(q)) : found
      if (index < 0) { notice = '文件中没有匹配的文本'; return }
      tab.start = index + 1
      tab.end = null
    }
    extending = false
    showSelection()
  }
</script>

<div class="wb-bar">
  <span class="wb-path truncate" title={tab.path}>{tab.path}</span>
  <button type="button" class="icon-button" title="复制相对路径" aria-label="复制相对路径"
    onclick={() => void copyText(tab.path).then(() => workspace.toast('已复制路径', 'success')).catch(e => workspace.report(e))}><Copy size={14} /></button>
  <button type="button" class="icon-button" title="重新读取文件" aria-label="重新读取文件" onclick={() => { revision++ }}><RefreshCw size={14} /></button>
</div>
{#if error}
  <div class="feed-status" role="alert">{error}<button type="button" class="button quiet" onclick={() => { revision++ }}>重试</button></div>
{:else if !file}
  <div class="feed-status"><span class="spinner"></span> 读取文件…</div>
{:else if file.binary || !file.content}
  <div class="feed-status">{file.binary ? '二进制文件，不支持文本预览' : '文件为空'} · {formatSize(file.size)}</div>
{:else}
  <form class="wb-filter" onsubmit={event => { event.preventDefault(); jump() }}>
    <Search size={13} />
    <input bind:value={term} aria-label="定位行或查找文本" placeholder="行号、范围 5-12 或文本" oninput={() => { notice = '' }} />
    <button class="button quiet compact" type="submit" disabled={!term.trim()}>定位</button>
  </form>
  <div class="wb-meta">
    <span>{file.language} · {lines.length} 行 · {formatSize(file.size)}</span>
    {#if file.truncated}<span class="danger-text">仅预览前 512 KiB</span>{/if}
  </div>
  {#if notice}<div class="feed-status" role="status">{notice}</div>{/if}
  <LineViewport bind:this={view} count={lines.length} initial={tab.scroll} position={value => { tab.scroll = value }} label="源码预览">
    {#snippet children(index)}
      {@const selected = Boolean(tab.start && index + 1 >= start && index + 1 <= end)}
      <div class="line" class:selected>
        <button type="button" aria-label={'第 ' + (index + 1) + ' 行'} aria-pressed={selected} title="点击选择，Shift 点击多选"
          onclick={event => select(index + 1, event.shiftKey)}>{index + 1}</button>
        <code>{#if html}{@html html[index] || ' '}{:else}{lines[index]}{/if}</code>
      </div>
    {/snippet}
  </LineViewport>
  <div class="wb-bar actions">
    <span>{tab.start ? 'L' + start + (end > start ? '–' + end : '') : '默认前 ' + end + ' 行'}</span>
    {#if tab.start}
      <button type="button" class="button quiet compact" aria-pressed={extending} onclick={() => { extending = !extending }}>{extending ? '点结束行' : '选范围'}</button>
    {/if}
    {#if source}<ReviewDraft {workspace} {source} {onDraft} />{/if}
  </div>
{/if}

<style>
  .wb-path { display: block; }
  .line { display: flex; height: var(--row-height); white-space: pre; }
  .line button { position: sticky; left: 0; width: 7ch; padding-right: 10px; text-align: right; color: var(--muted); background: var(--sidebar); border-right: 1px solid var(--stroke); user-select: none; }
  .line code { padding: 0 12px; color: var(--body); }
  .line.selected, .line.selected button, .line button:hover, .actions button[aria-pressed=true] { background: var(--active); color: var(--accent-text); }
  .actions { flex-wrap: wrap; border-top: 1px solid var(--stroke); border-bottom: 0; }
  .actions span { font-size: 12px; color: var(--muted); margin-right: auto; }
  .feed-status { overflow-wrap: anywhere; }
  @media (max-width: 680px) { .wb-filter input { font-size: 16px; } }
</style>
