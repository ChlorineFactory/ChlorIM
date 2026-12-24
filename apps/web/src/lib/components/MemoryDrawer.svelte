<script lang="ts">
  import { untrack } from 'svelte'
  import { BookOpen, Pin, PinOff, Plus, Quote, RefreshCw, Trash2 } from 'lucide-svelte'
  import type { Channel, Memory } from '@chiorim/shared'
  import { createMemory, deleteMemory, errorText, listMemories, updateMemory } from '$lib/api'
  import { formatStamp } from '$lib/format'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace, channel }: { workspace: Workspace; channel: Channel } = $props()

  let items = $state<Memory[]>([])
  let loading = $state(false)
  let busy = $state(false)
  let error = $state('')
  let creating = $state(false)
  let title = $state('')
  let content = $state('')
  let tagsRaw = $state('')
  let scope = $state<'workspace' | 'channel'>('workspace')
  let pinned = $state(true)
  let lastChannelId = ''

  async function refresh() {
    loading = true
    error = ''
    try {
      items = await listMemories({ channel_id: channel.id, workspace_id: channel.workspace_id ?? undefined })
    } catch (failure) {
      error = errorText(failure)
    } finally { loading = false }
  }

  async function addMemory(event: SubmitEvent) {
    event.preventDefault()
    if (!title.trim() || !content.trim()) return
    busy = true
    error = ''
    try {
      const tags = tagsRaw.split(/[,，\s]+/).map(t => t.trim()).filter(Boolean).slice(0, 12)
      const created = await createMemory({
        workspace_id: channel.workspace_id ?? null,
        channel_id: scope === 'channel' || !channel.workspace_id ? channel.id : null,
        title: title.trim(),
        content: content.trim(),
        tags,
        pinned,
      })
      items = [created, ...items]
      title = ''
      content = ''
      tagsRaw = ''
      creating = false
      workspace.toast('已保存到共享项目记忆', 'success')
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }

  async function togglePin(item: Memory) {
    busy = true
    error = ''
    try {
      const updated = await updateMemory(item.id, { pinned: !item.pinned })
      items = items.map(m => m.id === item.id ? updated : m)
      workspace.toast(updated.pinned ? '已开启自动注入所有 Agent' : '已取消自动注入', 'info')
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }

  async function removeItem(item: Memory) {
    const ok = await workspace.confirm({
      title: `删除记忆「${item.title}」`,
      description: '删除后 Agent 将不再自动继承此条项目记忆。',
      confirmLabel: '删除',
      danger: true,
    })
    if (!ok) return
    busy = true
    error = ''
    try {
      await deleteMemory(item.id)
      items = items.filter(m => m.id !== item.id)
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }

  $effect(() => {
    const id = channel.id
    if (id !== lastChannelId) {
      lastChannelId = id
      scope = channel.workspace_id ? 'workspace' : 'channel'
      untrack(() => { void refresh() })
    }
  })
</script>

<div class="wb-shell">
  <div class="wb-bar">
    <span class="wb-path"><BookOpen size={13} /> 共享记忆 ({items.filter(i => i.pinned).length} 条自动注入)</span>
    <button type="button" class="button primary compact" onclick={() => { creating = !creating }}>
      <Plus size={12} /> {creating ? '收起' : '新增记忆'}
    </button>
    <button type="button" class="icon-button" title="刷新" aria-label="刷新" disabled={loading} onclick={() => void refresh()}>
      <RefreshCw size={13} />
    </button>
  </div>

  {#if error}<p class="form-error wb-error">{error}</p>{/if}

  {#if creating}
    <form class="wb-mem-form" onsubmit={addMemory}>
      <input bind:value={title} required maxlength={200} placeholder="标题（如：部署规范 / 数据库约束 / 架构约定）" />
      <textarea bind:value={content} required rows="4" maxlength={16000} placeholder="详细内容，所有接入此频道的 Agent（Hermes / Claude / Codex / 云端模型）都会自动共享…"></textarea>
      <div class="wb-mem-row">
        {#if channel.workspace_id}
          <select bind:value={scope} aria-label="生效范围">
            <option value="workspace">整个文件夹分组共享</option>
            <option value="channel">仅当前频道共享</option>
          </select>
        {/if}
        <input bind:value={tagsRaw} placeholder="标签（逗号分隔，可选）" />
      </div>
      <div class="row-between">
        <label class="wb-mem-check"><input type="checkbox" bind:checked={pinned} /> 置顶并自动注入 Agent 上下文</label>
        <button type="submit" class="button primary compact" disabled={busy || !title.trim() || !content.trim()}>保存</button>
      </div>
    </form>
  {/if}

  <div class="drawer-scroll">
    {#if loading && !items.length}
      <div class="feed-status"><span class="spinner"></span> 读取共享记忆…</div>
    {:else if !items.length}
      <div class="feed-status">暂无共享记忆。点击右上角「新增记忆」记录项目架构、踩坑笔记或偏好，所有 Bot 将自动继承。</div>
    {:else}
      {#each items as item (item.id)}
        <article class="drawer-card wb-mem-card" class:pinned={item.pinned}>
          <div class="drawer-card-head">
            <strong class="truncate">{item.title}</strong>
            <span class="wb-scope-tag">{item.channel_id ? '频道' : '分组'}</span>
            {#if item.pinned}<span class="wb-scope-tag active">自动注入</span>{/if}
          </div>
          <p class="wb-mem-body">{item.content}</p>
          {#if item.tags.length}
            <div class="wb-tag-row">
              {#each item.tags as tag}<span class="wb-tag">#{tag}</span>{/each}
            </div>
          {/if}
          <div class="drawer-card-actions">
            <small class="push-right">{item.author_name} · {formatStamp(item.updated_at)}</small>
            <button type="button" class="icon-button" title="引用到输入框" aria-label="引用到输入框"
              onclick={() => { workspace.drafts.append(channel.id, workspace.threadId, `参考项目记忆「${item.title}」：\n${item.content}\n`); workspace.toast('已引用记忆', 'success') }}>
              <Quote size={13} />
            </button>
            <button type="button" class="icon-button" title={item.pinned ? '取消自动注入' : '开启自动注入'} aria-label={item.pinned ? '取消自动注入' : '开启自动注入'} disabled={busy}
              onclick={() => void togglePin(item)}>
              {#if item.pinned}<PinOff size={13} />{:else}<Pin size={13} />{/if}
            </button>
            <button type="button" class="icon-button danger-on-hover" title="删除记忆" aria-label="删除记忆" disabled={busy}
              onclick={() => void removeItem(item)}>
              <Trash2 size={13} />
            </button>
          </div>
        </article>
      {/each}
    {/if}
  </div>
</div>
