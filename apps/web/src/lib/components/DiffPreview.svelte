<script lang="ts">
  import { ArrowDown, ArrowUp, Code2 } from 'lucide-svelte'
  import type { GitDiffResponse } from '@chiorim/shared'
  import { parseDiff } from '$lib/workbench'
  import type { Workspace } from '$lib/stores/workspace.svelte'
  import LineViewport from './LineViewport.svelte'
  import ReviewDraft from './ReviewDraft.svelte'

  let { workspace, diff, sourcePath, onDraft }: {
    workspace: Workspace; diff: GitDiffResponse; sourcePath: string | null; onDraft: () => void
  } = $props()
  const parsed = $derived(parseDiff(diff.diff))
  let viewport = $state<LineViewport>()
  let hunk = $state(-1)

  function move(step: number) {
    const total = parsed.hunks.length
    hunk = hunk < 0 ? (step > 0 ? 0 : total - 1) : (hunk + step + total) % total
    viewport?.reveal(parsed.hunks[hunk])
  }
</script>

<div class="wb-diff-head">
  <strong class="truncate" title={diff.path ?? ''}>{diff.path}</strong>
  <span>{diff.staged ? '暂存区' : '工作区'}</span>
</div>
<div class="tools">
  <span class="added">+{parsed.added}</span><span class="removed">−{parsed.removed}</span>
  {#if parsed.hunks.length > 1}
    <button type="button" class="icon-button" aria-label="上一处改动" title="上一处改动" onclick={() => move(-1)}><ArrowUp size={14} /></button>
    <span>{hunk < 0 ? parsed.hunks.length + ' 段' : (hunk + 1) + '/' + parsed.hunks.length}</span>
    <button type="button" class="icon-button" aria-label="下一处改动" title="下一处改动" onclick={() => move(1)}><ArrowDown size={14} /></button>
  {/if}
  <span class="spacer"></span>
  {#if sourcePath}
    <button type="button" class="icon-button" title="打开工作区文件" aria-label="打开工作区文件" onclick={() => workspace.jumpToCode(sourcePath!)}><Code2 size={16} /></button>
  {/if}
  {#if diff.diff}<ReviewDraft {workspace} {diff} {onDraft} />{/if}
</div>
{#if diff.truncated}<div class="wb-meta danger-text">仅显示部分差异，统计不含截断内容。</div>{/if}
{#if diff.diff}
  <LineViewport bind:this={viewport} count={parsed.rows.length} label="Git 差异">
    {#snippet children(index)}
      {@const row = parsed.rows[index]}
      <div class={'wb-diff-line ' + row.kind}>
        <div class="gutter">
          <span>{row.old ?? ''}</span>
          {#if row.next && sourcePath && !diff.staged}
            <button type="button" aria-label={'跳转源码第 ' + row.next + ' 行'} title="跳转到工作区文件" onclick={() => workspace.jumpToCode(sourcePath!, row.next)}>{row.next}</button>
          {:else}<span>{row.next ?? ''}</span>{/if}
        </div>
        <code>{row.text}</code>
      </div>
    {/snippet}
  </LineViewport>
{:else}
  <div class="feed-status">无文本差异</div>
{/if}

<style>
  .wb-diff-head strong { flex: 1; min-width: 0; }
  .tools { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding: 5px 8px; color: var(--muted); font: 12px var(--mono); border-bottom: 1px solid var(--stroke); }
  .added { color: var(--green-text); }
  .removed { color: var(--red-text); }
  .spacer { flex: 1; }
  .gutter { display: flex; position: sticky; left: 0; user-select: none; color: var(--muted); background: var(--sidebar); border-right: 1px solid var(--stroke); margin-right: 9px; }
  .gutter > * { text-align: right; width: 6.5ch; padding-right: 6px; font-size: 11px; }
  .gutter button:hover { color: var(--accent-text); text-decoration: underline; }
</style>
