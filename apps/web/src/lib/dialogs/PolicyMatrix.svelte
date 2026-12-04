<script lang="ts">
  import { onMount } from 'svelte'
  import { ShieldAlert, Trash2 } from 'lucide-svelte'
  import type { PolicyAction, PolicyRule } from '@chiorim/shared'
  import { createPolicyRule, deletePolicyRule, errorText, listPolicyRules } from '$lib/api'
  import SaveBar from '$lib/components/settings/SaveBar.svelte'
  import SettingsSection from '$lib/components/settings/SettingsSection.svelte'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace }: { workspace: Workspace } = $props()

  let policies = $state<PolicyRule[]>([])
  let busy = $state(false)
  let error = $state('')

  let pattern = $state('')
  let action = $state<PolicyAction>('deny')
  let scopeType = $state<'global' | 'workspace' | 'channel'>('global')
  let scopeId = $state('')
  let description = $state('')
  let form = $state<HTMLFormElement>()
  const dirty = $derived(Boolean(pattern || description || scopeId || scopeType !== 'global' || action !== 'deny'))

  const isAdmin = $derived(workspace.user?.is_admin ?? false)
  const rooms = $derived(workspace.channels.filter(c => c.type !== 'dm'))

  function resetForm() {
    pattern = ''
    action = 'deny'
    scopeType = 'global'
    scopeId = ''
    description = ''
    error = ''
  }

  async function refresh() {
    error = ''
    try {
      policies = await listPolicyRules()
    } catch (failure) { error = errorText(failure) }
  }

  onMount(() => { void refresh() })

  async function addPolicy(event: SubmitEvent) {
    event.preventDefault()
    if (!pattern.trim()) return
    busy = true
    error = ''
    try {
      const created = await createPolicyRule({
        pattern: pattern.trim(),
        action,
        description: description.trim(),
        workspace_id: scopeType === 'workspace' ? (scopeId || null) : null,
        channel_id: scopeType === 'channel' ? (scopeId || null) : null,
      })
      policies = [created, ...policies]
      resetForm()
      workspace.toast('权限策略规则已添加', 'success')
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }

  async function removePolicy(id: string) {
    busy = true
    error = ''
    try {
      await deletePolicyRule(id)
      policies = policies.filter(r => r.id !== id)
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }
</script>

  <SettingsSection>
    {#snippet title()}<ShieldAlert size={14} /> 目录与频道命令权限策略矩阵{/snippet}
    {#snippet description()}
      按正则或关键词匹配命令与工具。拒绝规则会拦截执行，审批规则会发出确认卡片
    {/snippet}

    {#if error}<p class="form-error" role="alert">{error}</p>{/if}

    {#if isAdmin}
      <form bind:this={form} class="stack-form manage-card" onsubmit={addPolicy}>
        <div class="form-row two">
          <label>匹配规则（正则或关键词）
            <input bind:value={pattern} required maxlength={300} placeholder="例如：rm -rf|git push --force|sudo" spellcheck={false} />
          </label>
          <label>拦截动作
            <select bind:value={action}>
              <option value="deny">deny（直接拒绝拦截）</option>
              <option value="ask">ask（需要审批确认）</option>
              <option value="allow">allow（显式放行白名单）</option>
            </select>
          </label>
        </div>
        <div class="form-row two">
          <label>作用范围
            <select bind:value={scopeType} onchange={() => {
              scopeId = scopeType === 'workspace' ? (workspace.workspaces[0]?.id ?? '') : scopeType === 'channel' ? (rooms[0]?.id ?? '') : ''
            }}>
              <option value="global">全局生效</option>
              <option value="workspace">指定项目分组</option>
              <option value="channel">指定频道</option>
            </select>
          </label>
          {#if scopeType === 'workspace'}
            <label>项目分组
              <select bind:value={scopeId}>
                {#each workspace.workspaces as ws (ws.id)}<option value={ws.id}>{ws.name}</option>{/each}
              </select>
            </label>
          {:else if scopeType === 'channel'}
            <label>频道
              <select bind:value={scopeId}>
                {#each rooms as ch (ch.id)}<option value={ch.id}>#{ch.name}</option>{/each}
              </select>
            </label>
          {:else}
            <label>策略备注（可选）<input bind:value={description} maxlength={400} placeholder="例如：禁止破坏性删除与强推" /></label>
          {/if}
        </div>
        {#if scopeType !== 'global'}
          <label>策略备注（可选）<input bind:value={description} maxlength={400} placeholder="例如：生产目录禁止写操作" /></label>
        {/if}
        <SaveBar {workspace} {dirty} {busy} canSave={Boolean(pattern.trim())}
          onSave={() => form?.requestSubmit()} onReset={resetForm} />
      </form>
    {/if}

    <div class="manage-list">
      {#each policies as rule (rule.id)}
        <article class="manage-card row-between">
          <div>
            <div class="row-between" style="gap: 8px; justify-content: flex-start;">
              <span class="wb-scope-tag" class:danger-tag={rule.action === 'deny'} class:active={rule.action === 'allow'}>
                {rule.action.toUpperCase()}
              </span>
              <code>{rule.pattern}</code>
              <small class="muted">{rule.channel_id ? '频道级' : rule.workspace_id ? '分组级' : '全局'}</small>
            </div>
            {#if rule.description}<small class="muted">{rule.description}</small>{/if}
          </div>
          {#if isAdmin}
            <button type="button" class="icon-button danger-on-hover" disabled={busy} onclick={() => void removePolicy(rule.id)} title="删除规则" aria-label="删除规则">
              <Trash2 size={14} />
            </button>
          {/if}
        </article>
      {:else}
        <p class="muted">暂无自定义命令权限策略。</p>
      {/each}
    </div>
  </SettingsSection>
