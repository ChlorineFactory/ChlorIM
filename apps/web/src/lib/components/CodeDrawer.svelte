<script lang="ts">
  import { tick, untrack } from 'svelte'
  import { Files, X } from 'lucide-svelte'
  import type { Channel } from '@chiorim/shared'
  import type { Workspace } from '$lib/stores/workspace.svelte'
  import FileExplorer from './FileExplorer.svelte'
  import SourcePreview from './SourcePreview.svelte'

  let { workspace, channel, onDraft }: {
    workspace: Workspace; channel: Channel; onDraft: () => void
  } = $props()
  const tabs = $derived(workspace.workbench)
  let strip = $state<HTMLDivElement>()
  let preview = $state<SourcePreview>()

  $effect(() => {
    const jump = workspace.codeJumpTarget
    if (!jump) return
    workspace.codeJumpTarget = null
    untrack(() => {
      tabs.open(jump.relPath, jump.startLine, jump.endLine)
      void tick().then(() => preview?.showSelection())
    })
  })

  $effect(() => {
    if (tabs.active) void tick().then(() => strip?.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
  })
</script>

<div class="wb-shell">
  {#if tabs.tabs.length}
    <div class="files-bar">
      <button class="browse" type="button" aria-pressed={!tabs.active} onclick={() => { tabs.active = '' }}><Files size={14} />文件</button>
      <div class="strip" bind:this={strip} role="group" aria-label="已打开文件">
        {#each tabs.tabs as tab (tab.path)}
          <div class="tab" class:active={tab.path === tabs.active}>
            <button class="truncate" type="button" title={tab.path} aria-pressed={tab.path === tabs.active} aria-label={tab.path}
              onclick={() => tabs.open(tab.path)}>{tab.path.split('/').at(-1)}</button>
            <button class="close" type="button" aria-label={'关闭 ' + tab.path} onclick={() => tabs.close(tab.path)}><X size={13} /></button>
          </div>
        {/each}
      </div>
    </div>
  {/if}
  <div class="explorer" hidden={Boolean(tabs.current)}>
    <FileExplorer channelId={channel.id} open={path => tabs.open(path)} />
  </div>
  {#if tabs.current}
    {#key tabs.active}
      <SourcePreview bind:this={preview} {workspace} channelId={channel.id} tab={tabs.current} {onDraft} />
    {/key}
  {/if}
</div>

<style>
  .explorer:not([hidden]) { display: flex; flex: 1; min-height: 0; flex-direction: column; }
  .files-bar, .strip, .browse, .tab, .close { display: flex; align-items: stretch; font-size: 12px; }
  .files-bar { border-bottom: 1px solid var(--stroke); background: var(--rail); }
  .strip { overflow-x: auto; scrollbar-width: thin; min-width: 0; }
  .tab, .browse { flex: none; min-height: 36px; color: var(--muted); border-right: 1px solid var(--stroke); }
  .tab.active, .browse[aria-pressed=true] { box-shadow: inset 0 -2px var(--accent); color: var(--text); background: var(--card); }
  .browse, .close { align-items: center; gap: 5px; padding: 0 9px; }
  .tab .truncate { max-width: 145px; padding-left: 10px; }
  button:hover { color: var(--accent-text); }
  @media (hover: none), (max-width: 680px) { .tab, .browse { min-height: 42px; } .close { padding: 0 13px; } }
</style>
