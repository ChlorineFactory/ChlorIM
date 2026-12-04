<script lang="ts">
  import { shortcuts } from '$lib/shortcuts'
  import Dialog from './Dialog.svelte'

  let { close }: { close: () => void } = $props()
</script>

<Dialog title="快捷键" {close}>
  <dl class="shortcuts-list">
    {#each Object.entries(shortcuts) as [id, shortcut] (id)}
      <div>
        <dt><kbd>{shortcut.label}</kbd></dt>
        <dd>{shortcut.description}</dd>
      </div>
    {/each}
  </dl>
</Dialog>

<style>
  .shortcuts-list { display: grid; gap: 5px; }
  .shortcuts-list div { display: grid; grid-template-columns: minmax(116px, 1fr) minmax(0, 2fr); gap: 8px; align-items: center; padding: 4px 0; }
  kbd { display: inline-block; padding: 2px 5px; border: 1px solid var(--stroke-strong); border-radius: 4px; font-size: 11px; }
  dd { color: var(--muted); font-size: 12.5px; }
</style>
