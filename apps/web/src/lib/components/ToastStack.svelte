<script lang="ts">
  import { CheckCircle2, Info, OctagonAlert, X } from 'lucide-svelte'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace, inDialog = false }: { workspace: Workspace; inDialog?: boolean } = $props()
</script>

{#if workspace.toasts.length}
  <div class="toast-stack" class:in-dialog={inDialog} aria-live="polite">
    {#each workspace.toasts as item (item.id)}
      <div class="toast" class:success={item.kind === 'success'} class:error={item.kind === 'error'} role="status">
        {#if item.kind === 'success'}<CheckCircle2 size={15} />
        {:else if item.kind === 'error'}<OctagonAlert size={15} />
        {:else}<Info size={15} />{/if}
        <span>{item.text}</span>
        {#if item.action}
          <button type="button" class="button quiet compact" onclick={item.action.run}>{item.action.label}</button>
        {/if}
        <button type="button" class="icon-button" title="关闭通知" aria-label="关闭通知"
          onclick={() => workspace.dismissToast(item.id)}><X size={13} /></button>
      </div>
    {/each}
  </div>
{/if}

<style>
  .in-dialog { position: absolute; }
</style>
