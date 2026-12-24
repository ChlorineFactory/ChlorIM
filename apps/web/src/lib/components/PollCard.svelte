<script lang="ts">
  import { BarChart3, CheckCircle2, Lock } from 'lucide-svelte'
  import type { PollBlock } from '@chiorim/shared'
  import { closePoll, errorText, votePoll } from '$lib/api'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace, block, authorId, canManage = false }: {
    workspace: Workspace
    block: PollBlock
    authorId: string
    canManage?: boolean
  } = $props()

  let busy = $state(false)
  let error = $state('')

  const myId = $derived(workspace.user?.id ?? '')
  const closed = $derived(Boolean(block.closed_at))
  const canClose = $derived(!closed && (Boolean(workspace.user?.is_admin) || myId === authorId || canManage))

  async function vote(index: number) {
    if (closed || busy) return
    busy = true
    error = ''
    try {
      const msg = await votePoll(block.poll_id, index)
      workspace.messages.applyMessage(msg)
    } catch (e) {
      error = errorText(e)
    } finally {
      busy = false
    }
  }

  async function finish() {
    if (!canClose || busy) return
    busy = true
    error = ''
    try {
      const msg = await closePoll(block.poll_id)
      workspace.messages.applyMessage(msg)
    } catch (e) {
      error = errorText(e)
    } finally {
      busy = false
    }
  }

  function voterNames(ids: string[]) {
    return ids.map(id => workspace.directory[id]?.display_name ?? id).join('、')
  }
</script>

<div class="poll-card" class:closed>
  <div class="poll-head">
    <BarChart3 size={15} />
    <strong>{block.question}</strong>
    <span class="poll-meta">
      {block.multi_select ? '多选' : '单选'}{block.anonymous ? ' · 匿名' : ''}{closed ? ' · 已结束' : ''}
    </span>
  </div>

  <div class="poll-options">
    {#each block.options as opt, idx}
      {@const pct = block.total_votes > 0 ? Math.round((opt.votes / block.total_votes) * 100) : 0}
      {@const voted = opt.user_ids.includes(myId)}
      <button
        type="button"
        class="poll-option"
        class:voted
        disabled={closed || busy}
        title={opt.user_ids.length ? `投票者：${voterNames(opt.user_ids)}` : ''}
        onclick={() => vote(idx)}
      >
        <div class="poll-bar" style={`width:${pct}%`}></div>
        <span class="poll-opt-text">
          {#if voted}<CheckCircle2 size={13} />{/if}
          {opt.text}
        </span>
        <span class="poll-opt-stat">{opt.votes} 票 ({pct}%)</span>
      </button>
    {/each}
  </div>

  <div class="poll-foot">
    <span>共 {block.total_votes} 票</span>
    {#if canClose}
      <button type="button" class="btn-secondary btn-xs" disabled={busy} onclick={finish}>
        <Lock size={11} /> 结束投票
      </button>
    {/if}
  </div>
  {#if error}<p class="error-inline">{error}</p>{/if}
</div>
