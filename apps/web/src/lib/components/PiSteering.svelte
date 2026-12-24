<script lang="ts">
  import { tick } from 'svelte'
  import type { SteeringBlock, SteerSubmission } from '@chiorim/shared'
  import { ApiFailure, clientNonce, errorText, steerRun } from '$lib/api'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace, block, messageId, streaming }: {
    workspace: Workspace; block?: SteeringBlock; messageId: string; streaming: boolean
  } = $props()
  const labels = { pending: '等待确认', queued: 'Pi 已接收', rejected: '已拒绝', unknown: '未确认' }
  const draft = $derived(workspace.drafts.steering.get(messageId))
  const entries = $derived(block?.entries ?? [])
  const canSend = $derived(streaming && block && workspace.user?.id === block.sender_id &&
    workspace.hasPerm('send_messages') && workspace.hasPerm('trigger_bots') && (!draft || draft.run_id === block.run_id))
  const pending = $derived(entries.some(entry => entry.status === 'pending'))
  const busy = $derived(draft?.busy ?? false)
  let editingRun = $state<string>()
  const editing = $derived(Boolean(editingRun && editingRun === block?.run_id))
  let input = $state<HTMLTextAreaElement>()

  async function open() {
    editingRun = editing ? undefined : block?.run_id
    await tick()
    if (editing) input?.focus()
  }

  function edit(text: string) {
    if (!block || busy || !canSend) return
    if (!text) workspace.drafts.steering.delete(messageId)
    else workspace.drafts.steering.set(messageId, { text, run_id: block.run_id })
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault()
    if (busy || pending || !canSend || !draft?.text.trim() || entries.length >= 16) return
    const attempt: SteerSubmission = { id: draft.id ?? clientNonce(), text: draft.text.trim(), run_id: draft.run_id }
    const drafts = workspace.drafts.steering
    drafts.set(messageId, { ...attempt, busy: true })
    try {
      const result = await steerRun(messageId, attempt)
      if (drafts.get(messageId)?.id !== attempt.id) return
      if (result === 'queued') {
        workspace.toast('Pi 已接收，等待下一次模型调用', 'success')
        editingRun = undefined
        drafts.delete(messageId)
      } else if (result === 'rejected') {
        drafts.set(messageId, { ...attempt, id: undefined, error: 'Pi 没有接收这条指令。' })
      } else drafts.set(messageId, { ...attempt, error: '未收到确认，指令可能已排队。请先检查执行记录。' })
    } catch (failure) {
      if (drafts.get(messageId)?.id !== attempt.id) return
      const error = failure instanceof ApiFailure ? errorText(failure) : '连接中断，结果尚未确认。不会自动重发。'
      drafts.set(messageId, { ...attempt, error })
    }
  }
</script>

<div class="steer">
  {#if entries.length}
    <details>
      <summary>追加指令 · {entries.length} · {labels[entries[entries.length - 1].status]}</summary>
      {#each entries as entry (entry.id)}
        <p><strong>{labels[entry.status]}</strong> {entry.text}</p>
      {/each}
    </details>
  {/if}
  {#if canSend && (entries.length < 16 || editing)}
    <button type="button" class="button quiet compact" aria-expanded={editing} disabled={busy}
      onclick={open}>{editing ? '收起' : draft ? '继续编辑指令' : '追加指令'}</button>
  {/if}
  {#if editing && canSend && entries.length < 16}
    <form onsubmit={submit}>
      <textarea bind:this={input} value={draft?.text ?? ''} oninput={event => edit(event.currentTarget.value)}
        rows="2" maxlength="4000" disabled={busy} aria-label="给 Pi 追加指令" placeholder="例如：先只分析，不修改文件"></textarea>
      <div>
        <span>指令在本会话可见，已开始的操作不会撤销。</span>
        <button type="submit" class="button primary compact" disabled={busy || pending || !draft?.text.trim() || workspace.connection !== 'connected'}>
          {busy ? '等待确认…' : '发送给 Pi'}
        </button>
      </div>
      {#if draft?.error}<p class="form-error" role="alert">{draft.error}</p>{/if}
    </form>
  {:else if draft && !busy && (!canSend || entries.length >= 16)}
    <details>
      <summary>{draft.id ? '指令结果待核对' : '未发送的指令草稿'}</summary>
      <p>{draft.text}</p>
      <button type="button" class="button quiet compact" onclick={() => workspace.drafts.steering.delete(messageId)}>清除草稿</button>
    </details>
  {/if}
</div>

<style>
  .steer { display: flex; align-items: start; flex-wrap: wrap; gap: 5px; background: var(--card); border-radius: 8px; }
  .steer:not(:empty) { padding: 4px 8px; }
  details { flex: 1 1 130px; max-height: 155px; overflow: auto; }
  summary { cursor: pointer; padding-block: 5px; }
  p { white-space: pre-wrap; overflow-wrap: anywhere; }
  form { min-width: 0; flex-basis: 100%; display: grid; gap: 4px; }
  form div { display: flex; gap: 8px; align-items: center; justify-content: space-between; }
  textarea { width: 100%; font-size: 14px; color: var(--text); border: 1px solid var(--stroke-strong); border-radius: 7px; background: var(--field); padding: 7px; }
  @media (max-width: 680px) { textarea { font-size: 16px; } .button { min-height: 38px; } }
</style>
