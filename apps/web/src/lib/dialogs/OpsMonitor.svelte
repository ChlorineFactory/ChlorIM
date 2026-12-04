<script lang="ts">
  import { onMount } from 'svelte'
  import { Activity, Cpu, Database, Download, ExternalLink, HardDrive, RefreshCw, Server, ShieldCheck, Square } from 'lucide-svelte'
  import type { AuditLog, OpsLogEntry, OpsOverview, SystemVersion } from '@chiorim/shared'
  import { checkSystemVersion, downloadSystemBackup, errorText, getOpsLogs, getOpsOverview, listAuditLogs } from '$lib/api'
  import { formatStamp } from '$lib/format'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace }: { workspace: Workspace } = $props()

  let overview = $state<OpsOverview | null>(null)
  let logs = $state<OpsLogEntry[]>([])
  let auditLogs = $state<AuditLog[]>([])
  let logTab = $state<'runtime' | 'audit'>('runtime')
  let version = $state<SystemVersion | null>(null)
  let category = $state('')
  let loading = $state(false)
  let backingUp = $state(false)
  let error = $state('')

  function fmtUptime(seconds: number) {
    const d = Math.floor(seconds / 86400)
    const h = Math.floor((seconds % 86400) / 3600)
    const m = Math.floor((seconds % 3600) / 60)
    return d > 0 ? `${d}天 ${h}小时` : h > 0 ? `${h}小时 ${m}分` : `${m}分 ${seconds % 60}秒`
  }

  async function refresh(refreshVer = false) {
    loading = true
    error = ''
    try {
      const [ov, lg, ver, aud] = await Promise.all([
        getOpsOverview(),
        getOpsLogs(120, category || undefined),
        checkSystemVersion(refreshVer),
        listAuditLogs(100),
      ])
      overview = ov
      logs = lg
      version = ver
      auditLogs = aud
    } catch (failure) {
      error = errorText(failure)
    } finally { loading = false }
  }

  async function backup() {
    backingUp = true
    error = ''
    try {
      await downloadSystemBackup()
      workspace.toast('全量数据备份已开始下载', 'success')
    } catch (failure) { error = errorText(failure) }
    finally { backingUp = false }
  }

  async function abortRun(messageId: string) {
    try {
      await workspace.abort(messageId)
      workspace.toast('已发送中止指令', 'info')
      await refresh(false)
    } catch (failure) { error = errorText(failure) }
  }

  onMount(() => { void refresh(false) })
</script>

<div class="settings-section-stack">
  <div class="row-between">
    <div class="row-between" style="gap: 8px;">
      <strong>系统版本 v{overview?.version ?? version?.current ?? '...'}</strong>
      {#if version?.update_available}
        <a class="button primary compact" href={version.release_url ?? '#'} target="_blank" rel="noopener noreferrer">
          发现新版本 v{version.latest} <ExternalLink size={12} />
        </a>
      {:else if version?.latest}
        <span class="wb-scope-tag active">已是最新</span>
      {/if}
    </div>
    <div class="row-between" style="gap: 6px;">
      <button type="button" class="button compact" disabled={backingUp} onclick={() => void backup()}>
        <Download size={13} /> {backingUp ? '打包备份中…' : '一键导出全量备份'}
      </button>
      <button type="button" class="button quiet compact" disabled={loading} onclick={() => void refresh(true)}>
        <RefreshCw size={13} /> 刷新
      </button>
    </div>
  </div>

  {#if error}<p class="form-error" role="alert">{error}</p>{/if}

  {#if overview}
    <div class="ops-kpi-grid">
      <div class="manage-card ops-kpi">
        <small><Activity size={12} /> 运行时长</small>
        <strong>{fmtUptime(overview.uptime_s)}</strong>
        <small>在线客户端 {overview.clients_online}</small>
      </div>
      <div class="manage-card ops-kpi">
        <small><Cpu size={12} /> 服务端内存</small>
        <strong>{overview.memory_mb.rss} MB</strong>
        <small>Heap {overview.memory_mb.heap_used}/{overview.memory_mb.heap_total} MB</small>
      </div>
      <div class="manage-card ops-kpi">
        <small><Database size={12} /> SQLite 存储</small>
        <strong>{overview.db_size_kb >= 1024 ? `${(overview.db_size_kb / 1024).toFixed(1)} MB` : `${overview.db_size_kb} KB`}</strong>
        <small>WAL 增量回收</small>
      </div>
      <div class="manage-card ops-kpi">
        <small><Server size={12} /> 任务状态</small>
        <strong>{overview.active_runs.length} 运行中</strong>
        <small>离线队列 {overview.queued_runs.length}</small>
      </div>
    </div>

    <section class="ops-section">
      <h3>多机设备节点 ({overview.devices.length})</h3>
      <div class="manage-list">
        {#each overview.devices as dev (dev.bot_id)}
          <article class="manage-card">
            <div class="manage-card-top">
              <div class="row-between" style="gap: 7px;">
                <span class="wb-dot" class:ok={dev.online}></span>
                <strong>{dev.display_name}</strong>
                <small>@{dev.username} · {dev.driver ?? 'agent'}{#if dev.version} · v{dev.version}{/if}</small>
              </div>
              <span class="wb-scope-tag" class:active={dev.online}>{dev.online ? '在线' : '离线'}</span>
            </div>
            <small class="muted">{dev.hostname ?? '未知主机'}{#if dev.cwd} · <code>{dev.cwd}</code>{/if}</small>
            {#if dev.metrics}
              <div class="ops-metrics-row">
                <span><Cpu size={11} /> Load {dev.metrics.cpu_load}</span>
                <span><Activity size={11} /> RAM {dev.metrics.mem_used_pct}%</span>
                {#if dev.metrics.disk_free_mb !== undefined}
                  <span><HardDrive size={11} /> 磁盘剩余 {(dev.metrics.disk_free_mb / 1024).toFixed(1)} GB</span>
                {/if}
                <span>任务 {dev.metrics.active_tasks}</span>
              </div>
            {/if}
          </article>
        {:else}
          <p class="muted">暂无已注册的本机或远端设备节点。</p>
        {/each}
      </div>
    </section>

    {#if overview.active_runs.length || overview.queued_runs.length}
      <section class="ops-section">
        <h3>活跃任务与离线队列</h3>
        <div class="manage-list">
          {#each overview.active_runs as run (run.run_id)}
            <div class="manage-card row-between">
              <span><strong>@{run.bot_username}</strong> · 正在运行 · {formatStamp(run.started_at)}</span>
              <button type="button" class="button quiet compact danger-on-hover" onclick={() => void abortRun(run.message_id)}>
                <Square size={11} /> 中止
              </button>
            </div>
          {/each}
          {#each overview.queued_runs as q (q.message_id)}
            <div class="manage-card row-between">
              <span><strong>@{q.bot_username}</strong> · 离线排队中 · {formatStamp(q.created_at)}</span>
              <button type="button" class="button quiet compact danger-on-hover" onclick={() => void abortRun(q.message_id)}>取消</button>
            </div>
          {/each}
        </div>
      </section>
    {/if}
  {/if}

  <section class="ops-section">
    <div class="row-between">
      <div class="board-tabs">
        <button type="button" class:active={logTab === 'runtime'} onclick={() => { logTab = 'runtime' }}>
          实时运行日志 ({logs.length})
        </button>
        <button type="button" class:active={logTab === 'audit'} onclick={() => { logTab = 'audit' }}>
          <ShieldCheck size={12} /> 团队操作审计 ({auditLogs.length})
        </button>
      </div>
      {#if logTab === 'runtime'}
        <select bind:value={category} onchange={() => void refresh(false)} aria-label="日志分类过滤">
          <option value="">全部分类</option>
          <option value="bridge">Bridge / 设备</option>
          <option value="run">Agent 运行</option>
          <option value="automation">自动化</option>
          <option value="webhook">Webhook</option>
          <option value="system">系统</option>
        </select>
      {/if}
    </div>
    <div class="ops-log-box">
      {#if logTab === 'runtime'}
        {#each logs as entry (entry.id)}
          <div class="ops-log-line" class:warn={entry.level === 'warn'} class:err={entry.level === 'error'}>
            <small>{formatStamp(entry.ts)}</small>
            <span class="wb-scope-tag">{entry.category}</span>
            <span>{entry.message}</span>
          </div>
        {:else}
          <p class="muted" style="padding: 8px;">暂无运行日志</p>
        {/each}
      {:else}
        {#each auditLogs as row (row.id)}
          <div class="ops-log-line">
            <small>{formatStamp(row.created_at)}</small>
            <span class="wb-scope-tag">{row.action}</span>
            <strong>{row.actor_name}</strong>
            <span>{row.summary}</span>
          </div>
        {:else}
          <p class="muted" style="padding: 8px;">暂无团队审计记录</p>
        {/each}
      {/if}
    </div>
  </section>
</div>
