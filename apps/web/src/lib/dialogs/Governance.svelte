<script lang="ts">
  import { onMount } from 'svelte'
  import { Coins, Plus, RefreshCw, ShieldAlert, Trash2 } from 'lucide-svelte'
  import type { PolicyAction, PolicyRule, UsageSummary } from '@chiorim/shared'
  import { createPolicyRule, deletePolicyRule, errorText, getUsageSummary, listPolicyRules } from '$lib/api'
  import { formatStamp } from '$lib/format'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace }: { workspace: Workspace } = $props()

  let days = $state(7)
  let summary = $state<UsageSummary | null>(null)
  let policies = $state<PolicyRule[]>([])
  let loading = $state(false)
  let busy = $state(false)
  let error = $state('')

  let pattern = $state('')
  let action = $state<PolicyAction>('deny')
  let scopeType = $state<'global' | 'workspace' | 'channel'>('global')
  let scopeId = $state('')
  let description = $state('')

  const isAdmin = $derived(workspace.user?.is_admin ?? false)
  const rooms = $derived(workspace.channels.filter(c => c.type !== 'dm'))

  async function refresh() {
    loading = true
    error = ''
    try {
      const [u, p] = await Promise.all([getUsageSummary(days), listPolicyRules()])
      summary = u
      policies = p
    } catch (failure) { error = errorText(failure) }
    finally { loading = false }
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
      pattern = ''
      description = ''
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

<div class="settings-section-stack">
  <div class="row-between">
    <div class="row-between" style="gap: 8px;">
      <Coins size={15} />
      <strong>Token 账单与预算监控</strong>
      <select bind:value={days} onchange={() => void refresh()} aria-label="统计周期">
        <option value={1}>近 24 小时</option>
        <option value={7}>近 7 天</option>
        <option value={30}>近 30 天</option>
      </select>
    </div>
    <button type="button" class="button quiet compact" disabled={loading} onclick={() => void refresh()}>
      <RefreshCw size={13} /> 刷新
    </button>
  </div>

  {#if error}<p class="form-error" role="alert">{error}</p>{/if}

  {#if summary}
    <div class="ops-kpi-grid">
      <div class="manage-card ops-kpi">
        <small>今日预估费用</small>
        <strong>${summary.totals.today_cost_usd.toFixed(4)}</strong>
        <small>含预算熔断实时统计</small>
      </div>
      <div class="manage-card ops-kpi">
        <small>近 {summary.days} 天累计费用</small>
        <strong>${summary.totals.estimated_cost_usd.toFixed(4)}</strong>
        <small>{summary.totals.runs} 次运行</small>
      </div>
      <div class="manage-card ops-kpi">
        <small>输入 Tokens</small>
        <strong>{summary.totals.input_tokens.toLocaleString()}</strong>
        <small>上下文 + 记忆</small>
      </div>
      <div class="manage-card ops-kpi">
        <small>输出 Tokens</small>
        <strong>{summary.totals.output_tokens.toLocaleString()}</strong>
        <small>生成回复</small>
      </div>
    </div>

    <section class="ops-section">
      <h3>按 Bot 费用与日预算</h3>
      <div class="manage-list">
        {#each summary.by_bot as b (b.bot_id)}
          {@const pct = b.daily_budget_usd ? Math.min(100, Math.round((b.today_cost_usd / Math.max(0.0001, b.daily_budget_usd)) * 100)) : 0}
          <article class="manage-card">
            <div class="manage-card-top">
              <span><strong>{b.display_name}</strong> <small class="muted">@{b.username} · {b.runs} 次</small></span>
              <span>
                <strong>${b.estimated_cost_usd.toFixed(4)}</strong>
                {#if b.daily_budget_usd != null}
                  <small class="muted"> · 今日 ${b.today_cost_usd.toFixed(4)} / ${b.daily_budget_usd.toFixed(2)}</small>
                {/if}
              </span>
            </div>
            {#if b.daily_budget_usd != null}
              <div class="budget-bar"><div class="budget-fill" class:over={pct >= 100} style={`width:${pct}%`}></div></div>
            {/if}
          </article>
        {:else}
          <p class="muted">暂无 Bot 用量记录。</p>
        {/each}
      </div>
    </section>

    {#if summary.recent.length}
      <section class="ops-section">
        <h3>最近运行账单</h3>
        <div class="ops-log-box">
          {#each summary.recent.slice(0, 20) as r (r.id)}
            <div class="ops-log-line">
              <small>{formatStamp(r.created_at)}</small>
              <span class="wb-scope-tag">@{r.bot_username}</span>
              <span>{r.model ?? 'agent'} · in {r.input_tokens} / out {r.output_tokens} · ${(r.estimated_cost_usd).toFixed(5)} · {(r.duration_ms / 1000).toFixed(1)}s</span>
            </div>
          {/each}
        </div>
      </section>
    {/if}
  {/if}

  <section class="ops-section">
    <div class="row-between">
      <h3><ShieldAlert size={14} style="vertical-align: -2px;" /> 目录与频道命令权限策略矩阵</h3>
    </div>
    <p class="muted">按正则或关键词匹配高危命令/工具（如 <code>rm -rf|git push --force|DROP TABLE</code>），<code>deny</code> 自动拦截，<code>ask</code> 触发审批卡片。</p>

    {#if isAdmin}
      <form class="stack-form manage-card" onsubmit={addPolicy}>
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
        <div class="dialog-actions">
          <button type="submit" class="button primary" disabled={busy}><Plus size={13} /> 添加策略规则</button>
        </div>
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
            <button type="button" class="icon-button danger-on-hover" disabled={busy} onclick={() => void removePolicy(rule.id)} title="删除规则">
              <Trash2 size={14} />
            </button>
          {/if}
        </article>
      {:else}
        <p class="muted">暂无自定义命令权限策略。</p>
      {/each}
    </div>
  </section>
</div>
