<script lang="ts">
  import { untrack } from 'svelte'
  import { Forward, Layers, Send } from 'lucide-svelte'
  import { errorText, forwardMessages } from '$lib/api'
  import Dialog from './Dialog.svelte'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace, messageIds, close }: {
    workspace: Workspace; messageIds: string[]; close: () => void
  } = $props()

  let targetChannelId = $state(untrack(() => workspace.channels.find(c => !c.archived_at && c.id !== workspace.activeId)?.id ?? workspace.activeId))
  let mode = $state<'merged' | 'single'>(untrack(() => messageIds.length > 1 ? 'merged' : 'single'))
  let note = $state('')
  let busy = $state(false)
  let error = $state('')

  const targets = $derived(workspace.channels.filter(c => !c.archived_at && workspace.hasPerm('send_messages', c)))

  async function submit(event: SubmitEvent) {
    event.preventDefault()
    if (!targetChannelId || !messageIds.length) return
    busy = true
    error = ''
    try {
      await forwardMessages({
        message_ids: messageIds,
        target_channel_id: targetChannelId,
        mode,
        note: note.trim() || undefined,
      })
      workspace.selecting = false
      workspace.selectedIds = []
      workspace.toast(`已转发 ${messageIds.length} 条消息`, 'success')
      close()
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }
</script>

<Dialog title={`转发 ${messageIds.length} 条消息`} {close}>
  <form class="stack-form" onsubmit={submit}>
    <label>目标频道或私聊
      <select bind:value={targetChannelId} required>
        {#each targets as ch (ch.id)}
          <option value={ch.id}>{ch.type === 'dm' ? `私聊 · ${ch.dm_peer?.display_name ?? ''}` : `# ${ch.name}`}</option>
        {/each}
      </select>
    </label>

    {#if messageIds.length > 1}
      <div class="form-row two">
        <button type="button" class="theme-card" class:active={mode === 'merged'} onclick={() => { mode = 'merged' }}>
          <Layers size={15} /><strong>合并转发</strong>
        </button>
        <button type="button" class="theme-card" class:active={mode === 'single'} onclick={() => { mode = 'single' }}>
          <Forward size={15} /><strong>逐条转发</strong>
        </button>
      </div>
    {/if}

    <label>附言（可选）
      <textarea bind:value={note} rows="2" maxlength={2000} placeholder="可以顺手补充说明或 @某位队友/Bot…"></textarea>
    </label>

    {#if error}<p class="form-error" role="alert">{error}</p>{/if}

    <div class="dialog-actions">
      <button type="button" class="button quiet" onclick={close}>取消</button>
      <button type="submit" class="button primary" disabled={busy || !targetChannelId}>
        <Send size={13} /> 确认转发
      </button>
    </div>
  </form>
</Dialog>
