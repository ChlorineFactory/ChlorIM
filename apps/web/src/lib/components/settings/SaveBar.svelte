<script lang="ts">
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace, dirty, busy, canSave = true, allowPristine = false, saveLabel = '保存', onSave, onReset }: {
    workspace: Workspace
    dirty: boolean
    busy: boolean
    canSave?: boolean
    allowPristine?: boolean
    saveLabel?: string
    onSave: () => void
    onReset: () => void
  } = $props()

  $effect(() => dirty ? workspace.settings.trackDraft() : undefined)
</script>

<div class="settings-save-bar">
  {#if dirty}<span class="muted" role="status">有未保存的修改</span>{/if}
  <div class="row-actions">
    <button type="button" class="button quiet" disabled={busy} onclick={onReset}>放弃</button>
    <button type="submit" class="button primary" disabled={busy || (!dirty && !allowPristine) || !canSave}
      onclick={(event) => { event.preventDefault(); onSave() }}>{busy ? '处理中…' : saveLabel}</button>
  </div>
</div>

<style>
  .settings-save-bar {
    position: sticky;
    bottom: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    flex-wrap: wrap;
    padding: 8px;
    margin-top: 4px;
    background: var(--card);
    border: 1px solid var(--stroke);
    border-radius: 6px;
    font-size: 12px;
  }
  .row-actions { margin-inline-start: auto; }
</style>
