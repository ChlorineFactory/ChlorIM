<script lang="ts">
  import { onMount } from 'svelte'
  import { Plus, Sparkles, Trash2 } from 'lucide-svelte'
  import type { Skill, SkillScope } from '@chiorim/shared'
  import { createSkill, deleteSkill, errorText, listSkills } from '$lib/api'
  import SaveBar from '$lib/components/settings/SaveBar.svelte'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace }: { workspace: Workspace } = $props()

  let items = $state<Skill[]>([])
  let loading = $state(false)
  let busy = $state(false)
  let error = $state('')
  let creating = $state(false)

  let slug = $state('')
  let name = $state('')
  let description = $state('')
  let promptBody = $state('')
  let scope = $state<SkillScope>('global')
  let workspaceId = $state('')

  let form = $state<HTMLFormElement>()
  let original = $state('')
  const dirty = $derived(formValues() !== original)

  function formValues() {
    return JSON.stringify([slug, name, description, promptBody, scope, workspaceId])
  }

  function closeEditor() {
    creating = false
    error = ''
    slug = ''
    name = ''
    description = ''
    promptBody = ''
    scope = 'global'
    workspaceId = workspace.workspaces[0]?.id ?? ''
  }

  async function toggleEditor() {
    if (creating) {
      if (await workspace.settings.canLeave()) closeEditor()
    } else {
      original = formValues()
      creating = true
    }
  }

  async function load() {
    loading = true
    error = ''
    try {
      items = await listSkills()
      workspace.skills = items
    } catch (failure) { error = errorText(failure) }
    finally { loading = false }
  }

  onMount(() => {
    workspaceId = workspace.workspaces[0]?.id ?? ''
    void load()
  })

  async function submit(event: SubmitEvent) {
    event.preventDefault()
    if (!slug.trim() || !name.trim() || !promptBody.trim()) return
    busy = true
    error = ''
    try {
      const created = await createSkill({
        slug: slug.trim().toLowerCase(),
        name: name.trim(),
        description: description.trim(),
        prompt_body: promptBody.trim(),
        scope,
        workspace_id: scope === 'workspace' ? (workspaceId || null) : null,
      })
      items = [created, ...items]
      workspace.skills = items
      slug = ''
      name = ''
      description = ''
      promptBody = ''
      creating = false
      workspace.toast(`Skill /${created.slug} 已保存`, 'success')
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }

  async function removeItem(item: Skill) {
    const ok = await workspace.confirm({
      title: `删除 Skill /${item.slug}`,
      description: '删除后输入框的斜杠快捷模板与上下文注入将同步移除。',
      confirmLabel: '删除',
      danger: true,
    })
    if (!ok) return
    busy = true
    try {
      await deleteSkill(item.id)
      items = items.filter(s => s.id !== item.id)
      workspace.skills = items
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }
</script>

<div class="settings-stack">
  <div class="row-between">
    <p class="muted">统一管理可复用 Skill 与提示词模板：自动注入工作区 Agent 上下文，并可在输入框输入 <code>/</code> 一键套用。</p>
    <button type="button" class="button primary" disabled={busy} onclick={() => void toggleEditor()}>
      <Plus size={14} /> {creating ? '收起表单' : '新建 Skill'}
    </button>
  </div>

  {#if error}<p class="form-error" role="alert">{error}</p>{/if}

  {#if creating}
    <form bind:this={form} class="stack-form manage-card" onsubmit={submit}>
      <div class="form-row two">
        <label>斜杠标识（slug）
          <input bind:value={slug} required maxlength={64} placeholder="例如：pr-review / hotfix" spellcheck={false} />
        </label>
        <label>显示名称
          <input bind:value={name} required maxlength={100} placeholder="例如：严格 PR 审查模板" />
        </label>
      </div>
      <div class="form-row two">
        <label>生效范围
          <select bind:value={scope}>
            <option value="global">全局通用</option>
            <option value="workspace">仅指定项目分组</option>
          </select>
        </label>
        {#if scope === 'workspace'}
          <label>所属项目分组
            <select bind:value={workspaceId}>
              {#each workspace.workspaces as ws (ws.id)}<option value={ws.id}>{ws.name}</option>{/each}
            </select>
          </label>
        {:else}
          <label>一句话说明（可选）<input bind:value={description} maxlength={400} placeholder="简述该 Skill 的用途" /></label>
        {/if}
      </div>
      {#if scope === 'workspace'}
        <label>一句话说明（可选）<input bind:value={description} maxlength={400} placeholder="简述该 Skill 的用途" /></label>
      {/if}
      <label>模板正文（选择 <code>/{slug || 'slug'}</code> 时直接插入输入框）
        <textarea bind:value={promptBody} required rows="4" placeholder="例如：请从安全性、边界条件与性能三个维度审查以下改动，并给出可执行的修复代码："></textarea>
      </label>
      <SaveBar {workspace} {dirty} {busy} onSave={() => form?.requestSubmit()} onReset={closeEditor} />
    </form>
  {/if}

  {#if loading && !items.length}
    <div class="feed-status"><span class="spinner"></span> 读取 Skill 列表…</div>
  {:else}
    <div class="manage-list">
      {#each items as item (item.id)}
        <article class="manage-card">
          <div class="manage-card-top">
            <div class="row-between" style="gap: 8px;">
              <Sparkles size={14} />
              <code>/{item.slug}</code>
              <strong>{item.name}</strong>
              <span class="wb-scope-tag" class:active={item.scope === 'global'}>
                {item.scope === 'global' ? '全局' : '项目分组'}
              </span>
            </div>
            {#if workspace.user?.is_admin || workspace.user?.id === item.created_by}
              <button type="button" class="icon-button danger-on-hover" disabled={busy} onclick={() => void removeItem(item)} title="删除 Skill" aria-label="删除 Skill">
                <Trash2 size={14} />
              </button>
            {/if}
          </div>
          {#if item.description}<p class="muted" style="margin: 4px 0;">{item.description}</p>{/if}
          <p class="wb-mem-body">{item.prompt_body}</p>
        </article>
      {:else}
        <p class="muted">还没有自定义 Skill。创建一个后，在任意频道输入框键入 <code>/</code> 即可快速调用。</p>
      {/each}
    </div>
  {/if}
</div>
