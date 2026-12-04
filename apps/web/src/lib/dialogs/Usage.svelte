<script lang="ts">
  import { onMount } from 'svelte'
  import { Coins, RefreshCw } from 'lucide-svelte'
  import type { UsageSummary } from '@chiorim/shared'
  import { errorText, getUsageSummary } from '$lib/api'
  import { formatStamp } from '$lib/format'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace }: { workspace: Workspace } = $props()

  let days = $state(7)
  let summary = $state<UsageSummary | null>(null)
  let loading = $state(false)
  let error = $state('')

  async function refresh() {
    loading = true
    error = ''
    try {
      summary = await getUsageSummary(days)
    } catch (failure) { error = errorText(failure) }
    finally { loading = false }
  }

  onMount(() => { void refresh() })
</script>

<div class="settings-stack">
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
</div>
