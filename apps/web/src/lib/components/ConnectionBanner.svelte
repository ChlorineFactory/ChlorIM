<script lang="ts">
  import { CheckCircle2, WifiOff } from 'lucide-svelte'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace }: { workspace: Workspace } = $props()
  let banner = $state<'reconnecting' | 'connected' | null>(null)
  let showedReconnect = false

  $effect(() => {
    if (workspace.connection === 'reconnecting') {
      banner = null
      const timer = setTimeout(() => {
        banner = 'reconnecting'
        showedReconnect = true
      }, 2000)
      return () => clearTimeout(timer)
    }
    if (workspace.connection === 'connected' && showedReconnect) {
      showedReconnect = false
      banner = 'connected'
      const timer = setTimeout(() => { banner = null }, 2000)
      return () => clearTimeout(timer)
    }
    showedReconnect = false
    banner = null
  })
</script>

{#if banner}
  <div class="connection-banner" class:connected={banner === 'connected'} role="status" aria-live="polite">
    {#if banner === 'reconnecting'}
      <WifiOff size={15} aria-hidden="true" />
      <span>连接已断开，正在重连…{workspace.outbox.pending.length ? ` · ${workspace.outbox.pending.length} 条消息待发送` : ''}</span>
    {:else}
      <CheckCircle2 size={15} aria-hidden="true" />
      <span>已重新连接</span>
    {/if}
  </div>
{/if}

<style>
  .connection-banner {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 14px;
    border-bottom: 1px solid var(--stroke);
    background: var(--card);
    color: var(--amber);
    font-size: 12.5px;
  }
  .connection-banner.connected { color: var(--green-text); }
</style>
