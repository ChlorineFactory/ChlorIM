<script lang="ts">
  import { onMount } from 'svelte'
  import { Clock, History, Pause, Play, Plus, Trash2, Webhook as WebhookIcon, Zap } from 'lucide-svelte'
  import type { Automation, AutomationRun, Webhook } from '@chiorim/shared'
  import {
    createAutomation, deleteAutomation, errorText, listAutomationRuns, listAutomations, listWebhooks,
    runAutomationNow, updateAutomation,
  } from '$lib/api'
  import { formatStamp } from '$lib/format'
  import SaveBar from '$lib/components/settings/SaveBar.svelte'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace }: { workspace: Workspace } = $props()

  let items = $state<Automation[]>([])
  let webhooks = $state<Webhook[]>([])
  let runsMap = $state<Record<string, AutomationRun[]>>({})
  let expandedId = $state<string | null>(null)
  let loading = $state(false)
  let busy = $state(false)
  let error = $state('')
  let creating = $state(false)

  let name = $state('')
  let kind = $state<'cron' | 'webhook_rule'>('cron')
  let channelId = $state('')
  let botId = $state('')
  let cronExpr = $state('0 9 * * *')
  let timezone = $state('Asia/Shanghai')
  let webhookId = $state('')
  let matchRegex = $state('')
  let promptTemplate = $state('')
  let createThread = $state(true)

  const channels = $derived(workspace.channels.filter(c => c.type !== 'dm'))
  const bots = $derived(workspace.members.filter(m => m.kind === 'bot' && !m.disabled))

  let form = $state<HTMLFormElement>()
  let original = $state('')
  const dirty = $derived(formValues() !== original)

  function formValues() {
    return JSON.stringify([name, kind, channelId, botId, cronExpr, timezone, webhookId, matchRegex, promptTemplate, createThread])
  }

  function closeEditor() {
    creating = false
    error = ''
    name = ''
    kind = 'cron'
    channelId = channels.find(channel => channel.id === workspace.activeId)?.id ?? channels[0]?.id ?? ''
    botId = bots[0]?.id ?? ''
    cronExpr = '0 9 * * *'
    timezone = 'Asia/Shanghai'
    webhookId = ''
    matchRegex = ''
    promptTemplate = ''
    createThread = true
    void loadHooksForChannel(channelId)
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
    try { items = await listAutomations() }
    catch (failure) { error = errorText(failure) }
    finally { loading = false }
  }

  async function loadHooksForChannel(chId: string) {
    if (!chId) { webhooks = []; return }
    try {
      webhooks = await listWebhooks(chId)
      if (webhooks.length && !webhooks.some(w => w.id === webhookId)) webhookId = webhooks[0].id
    } catch { webhooks = [] }
  }

  onMount(() => {
    channelId = workspace.active?.type !== 'dm' ? (workspace.active?.id ?? channels[0]?.id ?? '') : (channels[0]?.id ?? '')
    botId = bots[0]?.id ?? ''
    void load()
    if (channelId) void loadHooksForChannel(channelId)
  })

  async function submit(event: SubmitEvent) {
    event.preventDefault()
    if (!name.trim() || !channelId || !botId || !promptTemplate.trim()) return
    busy = true
    error = ''
    try {
      const created = await createAutomation({
        name: name.trim(),
        kind,
        enabled: true,
        channel_id: channelId,
        bot_id: botId,
        cron_expr: kind === 'cron' ? cronExpr.trim() : null,
        timezone,
        webhook_id: kind === 'webhook_rule' ? webhookId : null,
        match_regex: kind === 'webhook_rule' ? (matchRegex.trim() || null) : null,
        prompt_template: promptTemplate.trim(),
        create_thread: createThread,
      })
      items = [created, ...items]
      name = ''
      promptTemplate = ''
      matchRegex = ''
      creating = false
      workspace.toast('自动化任务已创建', 'success')
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }

  async function toggleEnabled(item: Automation) {
    busy = true
    error = ''
    try {
      const updated = await updateAutomation(item.id, { enabled: !item.enabled })
      items = items.map(a => a.id === item.id ? updated : a)
      workspace.toast('已保存', 'success')
    } catch (failure) { error = errorText(failure); workspace.toast(error, 'error') }
    finally { busy = false }
  }

  async function runNow(item: Automation) {
    busy = true
    error = ''
    try {
      const run = await runAutomationNow(item.id)
      runsMap = { ...runsMap, [item.id]: [run, ...(runsMap[item.id] ?? [])] }
      workspace.toast(run.status === 'ok' ? `已立即触发「${item.name}」` : `执行失败：${run.summary}`, run.status === 'ok' ? 'success' : 'error')
      await load()
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }

  async function toggleHistory(id: string) {
    if (expandedId === id) { expandedId = null; return }
    expandedId = id
    try {
      const runs = await listAutomationRuns(id)
      runsMap = { ...runsMap, [id]: runs }
    } catch (failure) { error = errorText(failure) }
  }

  async function removeItem(item: Automation) {
    const ok = await workspace.confirm({
      title: `删除自动化「${item.name}」`,
      description: '删除后定时调度或 Webhook 自动触发规则将立即停止。',
      confirmLabel: '删除',
      danger: true,
    })
    if (!ok) return
    busy = true
    try {
      await deleteAutomation(item.id)
      items = items.filter(a => a.id !== item.id)
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }
</script>

<div class="settings-stack">
  <div class="row-between">
    <p class="muted">配置内置 Cron 定时任务（支持所有 Bot）或 Webhook 事件自动触发规则。</p>
    <button type="button" class="button primary" disabled={busy} onclick={() => void toggleEditor()}>
      <Plus size={14} /> {creating ? '收起表单' : '新建自动化'}
    </button>
  </div>

  {#if error}<p class="form-error" role="alert">{error}</p>{/if}

  {#if creating}
    <form bind:this={form} class="stack-form manage-card" onsubmit={submit}>
      <div class="form-row two">
        <label>任务名称<input bind:value={name} required maxlength={100} placeholder="例如：每日服务器巡检 / CI 失败自动排查" /></label>
        <label>触发类型
          <select bind:value={kind}>
            <option value="cron">Cron 定时调度</option>
            <option value="webhook_rule">Webhook 事件规则</option>
          </select>
        </label>
      </div>

      <div class="form-row two">
        <label>目标频道
          <select bind:value={channelId} onchange={() => void loadHooksForChannel(channelId)}>
            {#each channels as ch (ch.id)}<option value={ch.id}>#{ch.name}</option>{/each}
          </select>
        </label>
        <label>执行 Bot
          <select bind:value={botId}>
            {#each bots as b (b.id)}<option value={b.id}>{b.display_name} (@{b.username})</option>{/each}
          </select>
        </label>
      </div>

      {#if kind === 'cron'}
        <div class="form-row two">
          <label>5 段 Cron 表达式（分 时 日 月 周）
            <input bind:value={cronExpr} required placeholder="0 9 * * *" spellcheck={false} />
            <small class="cron-presets">
              快捷：
              <button type="button" class="choice-quick" onclick={() => { cronExpr = '0 * * * *' }}>每小时</button>
              <button type="button" class="choice-quick" onclick={() => { cronExpr = '0 9 * * *' }}>每天 09:00</button>
              <button type="button" class="choice-quick" onclick={() => { cronExpr = '0 9 * * 1' }}>每周一 09:00</button>
            </small>
          </label>
          <label>时区<input bind:value={timezone} placeholder="Asia/Shanghai" /></label>
        </div>
      {:else}
        <div class="form-row two">
          <label>监听 Webhook
            <select bind:value={webhookId} required>
              {#each webhooks as hook (hook.id)}<option value={hook.id}>{hook.name}</option>{:else}<option value="">当前频道暂无 Webhook</option>{/each}
            </select>
          </label>
          <label>内容正则过滤（可选）
            <input bind:value={matchRegex} placeholder="例如：failed|error|alert" spellcheck={false} />
          </label>
        </div>
        <label class="wb-mem-check"><input type="checkbox" bind:checked={createThread} /> 在 Webhook 消息下自动开新 Thread 排查</label>
      {/if}

      <label>派发指令模板（支持 <code>{'{{content}}'}</code> / <code>{'{{webhook}}'}</code>）
        <textarea bind:value={promptTemplate} required rows="3" placeholder="例如：请检查今日服务健康状态并汇报摘要"></textarea>
      </label>

      <SaveBar {workspace} {dirty} {busy} canSave={kind !== 'webhook_rule' || Boolean(webhookId)} onSave={() => form?.requestSubmit()} onReset={closeEditor} />
    </form>
  {/if}

  {#if loading && !items.length}
    <div class="feed-status"><span class="spinner"></span> 读取自动化列表…</div>
  {:else}
    <div class="manage-list">
      {#each items as item (item.id)}
        <article class="manage-card">
          <div class="manage-card-top">
            <div class="row-between" style="gap: 8px;">
              {#if item.kind === 'cron'}<Clock size={14} />{:else}<WebhookIcon size={14} />{/if}
              <strong>{item.name}</strong>
              <span class="wb-scope-tag" class:active={item.enabled}>{item.enabled ? '已启用' : '已暂停'}</span>
            </div>
            <div class="row-between" style="gap: 4px;">
              <button type="button" class="button quiet compact" disabled={busy} onclick={() => void runNow(item)} title="立即执行一次">
                <Zap size={12} /> 立即运行
              </button>
              <button type="button" class="icon-button" disabled={busy} onclick={() => void toggleEnabled(item)} title={item.enabled ? '暂停' : '启用'} aria-label={item.enabled ? '暂停' : '启用'}>
                {#if item.enabled}<Pause size={14} />{:else}<Play size={14} />{/if}
              </button>
              <button type="button" class="icon-button" onclick={() => void toggleHistory(item.id)} title="执行记录" aria-label="执行记录">
                <History size={14} />
              </button>
              <button type="button" class="icon-button danger-on-hover" disabled={busy} onclick={() => void removeItem(item)} title="删除" aria-label="删除">
                <Trash2 size={14} />
              </button>
            </div>
          </div>
          <p class="muted" style="margin: 4px 0;">
            #{item.channel_name} → <strong>@{item.bot_username}</strong>
            {#if item.kind === 'cron'} · <code>{item.cron_expr}</code> ({item.timezone}){#if item.next_run_at} · 下次: {formatStamp(item.next_run_at)}{/if}
            {:else if item.match_regex} · 匹配 <code>/{item.match_regex}/i</code>{/if}
          </p>
          <p class="wb-mem-body">{item.prompt_template}</p>

          {#if expandedId === item.id}
            <div class="ops-runs-box">
              {#each runsMap[item.id] ?? [] as r (r.id)}
                <div class="ops-run-row">
                  <span class="wb-scope-tag" class:active={r.status === 'ok'}>{r.status}</span>
                  <span class="truncate">{r.summary}</span>
                  <small>{formatStamp(r.started_at)}</small>
                </div>
              {:else}
                <small class="muted">暂无执行记录</small>
              {/each}
            </div>
          {/if}
        </article>
      {:else}
        <p class="muted">暂无自动化任务。点击右上角「新建自动化」即可开始定时巡检或事件自动响应。</p>
      {/each}
    </div>
  {/if}
</div>
