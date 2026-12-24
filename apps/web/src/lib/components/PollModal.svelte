<script lang="ts">
  import { BarChart3, Plus, Trash2, X } from 'lucide-svelte'
  import { createPoll, errorText } from '$lib/api'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace, channelId, threadRootId = null, close }: {
    workspace: Workspace
    channelId: string
    threadRootId?: string | null
    close: () => void
  } = $props()

  let question = $state('')
  let options = $state(['', ''])
  let multiSelect = $state(false)
  let anonymous = $state(false)
  let busy = $state(false)
  let error = $state('')

  function addOption() {
    if (options.length < 10) options = [...options, '']
  }

  function removeOption(idx: number) {
    if (options.length > 2) options = options.filter((_, i) => i !== idx)
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault()
    const cleanOpts = options.map(o => o.trim()).filter(Boolean)
    if (!question.trim() || cleanOpts.length < 2) {
      error = '请填写投票问题并至少提供 2 个选项'
      return
    }
    busy = true
    error = ''
    try {
      const msg = await createPoll(channelId, {
        question: question.trim(),
        options: cleanOpts,
        multi_select: multiSelect,
        anonymous,
        thread_root_id: threadRootId,
      })
      workspace.messages.applyMessage(msg, true)
      close()
    } catch (err) {
      error = errorText(err)
    } finally {
      busy = false
    }
  }
</script>

<div class="modal-backdrop" role="dialog" aria-modal="true" aria-label="发起投票" tabindex="-1"
  onclick={e => { if (e.target === e.currentTarget) close() }}
  onkeydown={e => { if (e.key === 'Escape') close() }}>
  <form class="modal-card poll-modal" onsubmit={submit}>
    <header class="modal-header">
      <h2><BarChart3 size={17} /> 发起频道投票</h2>
      <button type="button" class="icon-button" onclick={close} aria-label="关闭" title="关闭"><X size={16} /></button>
    </header>

    <div class="modal-body">
      <label class="field">
        <span>投票主题</span>
        <input type="text" bind:value={question} placeholder="例如：本周迭代优先做哪一项？" maxlength={300} required />
      </label>

      <div class="field">
        <span>选项（至少 2 项）</span>
        <div class="poll-edit-options">
          {#each options as opt, i}
            <div class="poll-edit-row">
              <input type="text" value={opt} placeholder={`选项 ${i + 1}`} maxlength={160}
                oninput={(e) => { options = options.map((v, idx) => idx === i ? e.currentTarget.value : v) }} />
              {#if options.length > 2}
                <button type="button" class="icon-button" onclick={() => removeOption(i)} aria-label="删除选项" title="删除选项"><Trash2 size={14} /></button>
              {/if}
            </div>
          {/each}
        </div>
        {#if options.length < 10}
          <button type="button" class="button quiet compact" style="margin-top:6px" onclick={addOption}>
            <Plus size={13} /> 添加选项
          </button>
        {/if}
      </div>

      <div class="poll-toggles">
        <label class="check-row"><input type="checkbox" bind:checked={multiSelect} /> 允许每人多选</label>
        <label class="check-row"><input type="checkbox" bind:checked={anonymous} /> 匿名投票（隐藏投票人）</label>
      </div>
      {#if error}<p class="form-error">{error}</p>{/if}
    </div>

    <footer class="modal-footer">
      <button type="button" class="button quiet" onclick={close}>取消</button>
      <button type="submit" class="button primary" disabled={busy}>{busy ? '发布中…' : '发布投票'}</button>
    </footer>
  </form>
</div>
