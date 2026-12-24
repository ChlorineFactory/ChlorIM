<script lang="ts">
  import { Bot, Quote } from 'lucide-svelte'
  import type { CodeQuoteBlock, GitDiffResponse } from '@chiorim/shared'
  import type { Workspace } from '$lib/stores/workspace.svelte'
  import Dialog from './Dialog.svelte'

  let { workspace, source, diff, onDraft }: {
    workspace: Workspace
    source?: CodeQuoteBlock
    diff?: GitDiffResponse
    onDraft: () => void
  } = $props()

  let open = $state(false)
  let username = $state('')
  let error = $state('')
  const agents = $derived(workspace.hasPerm('trigger_bots') ? workspace.roomAgents : [])
  const direct = $derived(workspace.active?.type === 'dm')
  const subject = $derived(source
    ? source.rel_path + '#L' + source.start_line + (source.end_line === source.start_line ? '' : '-L' + source.end_line)
    : (diff?.path || 'Git Diff') + (diff?.staged ? '（已暂存）' : '（工作区）'))
  const partial = $derived(diff && (diff.truncated || diff.diff.length > 6000))

  function prepare(review: boolean) {
    const id = workspace.activeId
    const existing = workspace.drafts.get(id)
    let prompt = review ? '请评审 ' + subject + '，指出可能的缺陷并给出修改建议。' : ''
    if (diff) {
      const fragment = diff.diff.slice(0, 6000)
      const fence = '~'.repeat(Math.max(3, ...Array.from(fragment.matchAll(/~+/g), m => m[0].length + 1)))
      prompt += (partial ? '（仅包含部分差异）' : '') + '\n' + fence + 'diff\n' + fragment + '\n' + fence + '\n'
    }
    const agent = review && !direct ? username : ''
    const text = existing?.text ?? ''
    const mention = agent && !text.split(/\s+/).includes('@' + agent) ? '@' + agent + ' ' : ''
    const next = mention + text + (text && prompt && !text.endsWith('\n') ? '\n' : '') + prompt
    const quotes = existing?.codeQuotes ?? []
    if (next.length > 60000) error = '草稿过长，请先缩短已有消息。'
    else if (source && quotes.length >= 5) error = '每条消息最多引用 5 段代码。'
    else if (source && (source.snippet.length > 16000 || source.rel_path.length > 1024)) error = '引用过长，请缩小行范围或选择较短的路径。'
    else {
      workspace.drafts.set(id, { text: next, attachments: existing?.attachments ?? [], codeQuotes: source ? [...quotes, source] : quotes })
      open = false
      workspace.toast('已加入草稿，确认后发送', 'success')
      onDraft()
      return
    }
    if (!open) workspace.toast(error, 'error')
  }
</script>

{#if workspace.hasPerm('send_messages')}
  {#if source}
    <button type="button" class="button quiet compact" aria-label="引用代码" title={'引用 ' + subject} onclick={() => prepare(false)}><Quote size={13} />引用</button>
  {/if}
  <button type="button" class="button primary compact" aria-label="评审草稿" onclick={() => {
    error = ''
    username = agents.length === 1 ? agents[0].username : ''
    open = true
  }}><Bot size={14} />评审</button>
{/if}

{#if open}
  <Dialog title="准备代码评审" close={() => { open = false }}>
    <div class="stack-form">
      <strong class="break-text">{subject}</strong>
      {#if !direct && agents.length}
        <label>评审 Agent
          <select bind:value={username}>
            <option value="">暂不指定</option>
            {#each agents as agent (agent.id)}
              <option value={agent.username}>{agent.display_name} · @{agent.username}{agent.online ? '' : ' · 离线'}</option>
            {/each}
          </select>
        </label>
      {/if}
      {#if partial}<p class="danger-text">差异过长，仅附上预览的前 6000 个字符。</p>{/if}
      <p class="muted">将{source ? '所选代码' : '当前 Diff'}追加到频道草稿，不会自动发送。发送前请检查敏感信息和已有的 @ 提及。</p>
      {#if error}<p class="form-error" role="alert">{error}</p>{/if}
      <div class="dialog-actions">
        <button class="button quiet" type="button" onclick={() => { open = false }}>取消</button>
        <button class="button primary" type="button" onclick={() => prepare(true)}>加入草稿</button>
      </div>
    </div>
  </Dialog>
{/if}
