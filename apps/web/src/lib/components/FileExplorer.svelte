<script lang="ts">
  import { onMount } from 'svelte'
  import { SvelteMap, SvelteSet } from 'svelte/reactivity'
  import { ChevronRight, FileText, Folder, FolderOpen, RefreshCw, Search, X } from 'lucide-svelte'
  import type { CodeTreeEntry, CodeTreeResponse } from '@chiorim/shared'
  import { getCodeTree, errorText } from '$lib/api'
  import { formatSize } from '$lib/format'
  import { findProjectFiles } from '$lib/workbench'

  let { channelId, open }: { channelId: string; open: (path: string) => void } = $props()
  const pages = new SvelteMap<string, CodeTreeResponse>()
  const expanded = new SvelteSet<string>()
  const errors = new SvelteMap<string, string>()
  const pending = new SvelteMap<string, AbortController>()
  let query = $state('')
  let results = $state.raw<CodeTreeEntry[] | null>(null)
  let notice = $state('')
  let search = $state.raw<AbortController | null>(null)
  const matches = $derived.by(() => {
    const term = query.trim().toLowerCase()
    if (results) return results
    const files = new Map<string, CodeTreeEntry>()
    for (const page of pages.values()) {
      for (const item of page.entries) {
        if (item.kind === 'file' && item.rel_path.toLowerCase().includes(term)) files.set(item.rel_path, item)
      }
    }
    return [...files.values()]
  })

  async function load(path: string) {
    if (pending.has(path)) return
    const request = new AbortController()
    pending.set(path, request)
    errors.delete(path)
    try {
      const page = await getCodeTree(channelId, path, request.signal)
      if (!request.signal.aborted) pages.set(path, page)
    } catch (failure) {
      if (!request.signal.aborted) errors.set(path, errorText(failure))
    } finally { if (pending.get(path) === request) pending.delete(path) }
  }

  function toggle(path: string) {
    if (expanded.has(path)) { expanded.delete(path); return }
    expanded.add(path)
    if (!pages.has(path)) void load(path)
  }

  function cancel() {
    search?.abort()
    search = null
    results = null
    notice = ''
  }

  function reset() {
    cancel()
    for (const request of pending.values()) request.abort()
    pending.clear()
    pages.clear()
    errors.clear()
    expanded.clear()
  }

  async function find() {
    cancel()
    if (!query.trim()) return
    const request = new AbortController()
    search = request
    results = []
    try {
      const { partial, skipped } = await findProjectFiles(query,
        async path => pages.get(path) ?? getCodeTree(channelId, path, request.signal), request.signal,
        (files, count) => { results = files; notice = '已搜索 ' + count + ' 个目录' })
      if (request.signal.aborted) return
      if (partial) notice += ' · 达到扫描上限，结果可能不完整'
      if (skipped) notice += ' · 跳过 ' + skipped + ' 个不可读目录'
    } catch (failure) {
      if (!request.signal.aborted) notice = errorText(failure)
    } finally { if (search === request) search = null }
  }

  onMount(() => { void load(''); return reset })
</script>

{#snippet fileRow(item: CodeTreeEntry, depth: number, showPath = false)}
  <button type="button" class="wb-tree-row" title={item.rel_path} style:padding-left={10 + Math.min(depth, 10) * 14 + 'px'}
    onclick={() => open(item.rel_path)}>
    <FileText size={14} class="wb-file-icon" />
    <span class="truncate">{showPath ? item.rel_path : item.name}</span>
    {#if item.size !== undefined}<small>{formatSize(item.size)}</small>{/if}
  </button>
{/snippet}

{#snippet folder(path: string, depth: number, ancestors: string[])}
  {@const page = pages.get(path)}
  {#if pending.has(path)}
    <div class="feed-status"><span class="spinner"></span>读取目录…</div>
  {:else if errors.has(path)}
    <div class="feed-status" role="alert">{errors.get(path)}<button type="button" class="button quiet compact" onclick={() => void load(path)}>重试</button></div>
  {:else if page}
    {#each page.entries as item (item.name)}
      {#if item.kind === 'file'}
        {@render fileRow(item, depth)}
      {:else}
        {@const opened = expanded.has(item.rel_path)}
        {@const cycle = ancestors.includes(item.path) || item.path === page.path}
        <button type="button" class="wb-tree-row" aria-expanded={opened} disabled={cycle} title={item.rel_path}
          style:padding-left={8 + Math.min(depth, 10) * 14 + 'px'} onclick={() => toggle(item.rel_path)}>
          <ChevronRight size={12} />
          {#if opened}<FolderOpen size={15} class="wb-dir-icon" />{:else}<Folder size={15} class="wb-dir-icon" />{/if}
          <span class="truncate">{item.name}</span>
        </button>
        {#if opened && !cycle}{@render folder(item.rel_path, depth + 1, [...ancestors, page.path])}{/if}
      {/if}
    {:else}<div class="feed-status">空目录</div>{/each}
    {#if page.entries.length >= 300}<small>每个目录最多显示 300 项</small>{/if}
  {/if}
{/snippet}

<form class="wb-filter" onsubmit={event => { event.preventDefault(); void find() }}>
  <Search size={14} />
  <input type="search" aria-label="搜索项目文件" placeholder="输入文件名，回车搜索项目" bind:value={query} oninput={cancel} />
  {#if search}
    <button type="button" class="icon-button" aria-label="停止搜索" onclick={cancel}><X size={15} /></button>
  {:else if query.trim()}
    <button type="submit" class="button quiet compact">搜索项目</button>
  {:else}
    <button type="button" class="icon-button" title="刷新目录" aria-label="刷新目录" onclick={() => { reset(); void load('') }}><RefreshCw size={14} /></button>
  {/if}
</form>
<div class="wb-tree-list">
  {#if query.trim()}
    <small role="status">{notice || '筛选已加载的文件，回车搜索子目录'} · {matches.length} 个文件</small>
    {#each matches as item (item.rel_path)}{@render fileRow(item, 0, true)}{/each}
  {:else}
    {@render folder('', 0, [])}
  {/if}
</div>

<style>
  .wb-tree-row { flex: none; min-height: 32px; }
  .wb-tree-row[aria-expanded=true] :global(svg:first-child) { transform: rotate(90deg); }
  .wb-tree-list > small { padding: 6px; color: var(--muted); font-size: 12px; }
  .feed-status { overflow-wrap: anywhere; }
  @media (hover: none), (max-width: 680px) {
    .wb-tree-row { min-height: 42px; }
    .wb-filter input { font-size: 16px; }
  }
</style>
