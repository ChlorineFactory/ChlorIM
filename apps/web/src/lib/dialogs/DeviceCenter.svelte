<script lang="ts">
  import { untrack } from 'svelte'
  import { Bot, ChevronDown, FolderOpen, FolderPlus, MessageSquare, Monitor, Pencil, Plus, RefreshCw } from 'lucide-svelte'
  import type { OpsOverview, Workspace as Project } from '@chiorim/shared'
  import { errorText, getOpsOverview } from '$lib/api'
  import Dialog from '$lib/components/Dialog.svelte'
  import EmptyState from '$lib/components/EmptyState.svelte'
  import DeviceMetrics from '$lib/components/DeviceMetrics.svelte'
  import ExecutionTasks from '$lib/components/ExecutionTasks.svelte'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace, initialId, close, addProject, editProject, newChannel }: {
    workspace: Workspace
    initialId: string
    close: () => void
    addProject: (id: string) => void
    editProject: (project: Project) => void
    newChannel: (projectId: string) => void
  } = $props()

  const admin = $derived(Boolean(workspace.user?.is_admin))
  const connected = $derived(workspace.connection === 'connected')
  const devices = $derived(workspace.remoteDevices.map(device => ({
    ...device, projects: workspace.workspaces.filter(project => project.host_bot_id === device.bot_id),
  })).sort((a, b) => Number(b.bot_id === initialId) - Number(a.bot_id === initialId) || Number(b.online) - Number(a.online)))
  const online = $derived(devices.filter(device => device.online))
  const presenceKey = $derived(devices.map(d => d.bot_id + ':' + d.online).join(','))
  let selected = $state(untrack(() => initialId || online[0]?.bot_id || devices[0]?.bot_id || ''))
  let query = $state('')
  const filtered = $derived.by(() => {
    const search = query.trim().toLowerCase()
    if (!search) return devices
    return devices.filter(d => [d.display_name, '@' + d.username, d.hostname, d.driver,
      ...d.projects.flatMap(p => [p.name, p.work_dir])].some(value => value?.toLowerCase().includes(search)))
  })

  let overview = $state.raw<OpsOverview | null>(null)
  let error = $state('')
  let loading = $state(false)
  let revision = $state(0)
  function refresh() { revision++ }

  // Presence comes from the workspace socket. Only admins fetch resource and run data.
  $effect(() => {
    overview = null
    error = ''
    loading = false
    if (!admin || !connected || !presenceKey) return
    void revision
    let timer: ReturnType<typeof setTimeout> | undefined
    let request: AbortController | undefined
    async function update() {
      if (document.hidden || request) return
      const controller = new AbortController()
      request = controller
      loading = true
      try {
        const snapshot = await getOpsOverview(controller.signal)
        if (controller.signal.aborted) return
        overview = snapshot
        error = ''
      } catch (failure) {
        if (controller.signal.aborted) return
        overview = null
        error = errorText(failure)
      } finally {
        if (!controller.signal.aborted) {
          loading = false
          request = undefined
          timer = setTimeout(update, 10_000)
        }
      }
    }
    function visibility() {
      clearTimeout(timer)
      if (document.hidden) {
        request?.abort()
        request = undefined
        loading = false
      } else void update()
    }
    document.addEventListener('visibilitychange', visibility)
    void update()
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      clearTimeout(timer)
      request?.abort()
    }
  })

  function manage(botId?: string) {
    close()
    void workspace.settings.open('bots', botId ? { botId } : null)
  }

  async function chat(id: string) {
    try { await workspace.dm(id); close() }
    catch (failure) { workspace.report(failure) }
  }
</script>

<Dialog title="远程设备" {close} wide>
  <div class="center">
    <div class="toolbar">
      <strong>{connected ? online.length + ' / ' + devices.length + ' 在线' : '连接恢复中…'}</strong>
      <button type="button" class="button quiet compact" onclick={() => manage()}><Bot size={15} /> Agent 管理</button>
      {#if admin && devices.length}
        <button type="button" class="icon-button" title="刷新资源和任务" aria-label="刷新资源和任务" disabled={!connected || loading} onclick={refresh}>
          {#if loading}<span class="spinner"></span>{:else}<RefreshCw size={15} />{/if}
        </button>
      {/if}
    </div>
    {#if devices.length || query}
      <input type="search" aria-label="搜索设备或项目" placeholder="搜索主机、Agent 或项目…" bind:value={query} />
    {/if}
    {#if error}<p class="form-error" role="alert">资源和任务加载失败：{error}</p>{/if}
    {#if initialId && !devices.some(d => d.bot_id === initialId)}<p class="muted">当前项目绑定的设备不可用，请检查 Agent 设置。</p>{/if}
    {#each filtered as device (device.bot_id)}
      {@const id = device.bot_id}
      {@const expanded = selected === id}
      {@const stats = overview?.devices.find(row => row.bot_id === id)}
      {@const running = overview?.active_runs.filter(run => run.bot_id === id).length}
      {@const queued = overview?.queued_runs.filter(run => run.bot_id === id).length}
      <article class:expanded>
        <button type="button" class="identity" aria-expanded={expanded} onclick={() => { selected = expanded ? '' : id }}>
          <span class="machine" class:online={device.online}><Monitor size={18} /></span>
          <span class="name">
            <strong>{device.hostname || device.display_name}</strong>
            <small>@{device.username} · {device.driver ?? 'Bridge'} · <span>{device.projects.length} 个项目</span></small>
            {#if running || queued}<small>{running} 运行中 · {queued} 排队</small>{/if}
          </span>
          <span class:online={device.online}>{!connected ? '未知' : device.online ? '在线' : '离线'}</span>
          <ChevronDown size={15} />
        </button>
        {#if expanded}
          <div class="details">
            {#if device.online && device.runtime}
              <div class="runtime">
                <strong>{device.display_name}</strong>
                {#if device.runtime.version}<span>Bridge v{device.runtime.version}</span>{/if}
                {#if device.runtime.cwd}<code>{device.runtime.cwd}</code>{/if}
              </div>
              {#if admin && stats?.metrics}
                <DeviceMetrics metrics={stats.metrics} />
              {:else if admin && stats}
                <small>等待 Bridge 上报资源数据</small>
              {/if}
            {:else if connected}
              <small>设备离线。在目标主机启动 Bridge，重连后将自动恢复目录浏览和排队任务。</small>
            {/if}
            <div class="actions">
              {#if device.canBind}
                <button type="button" class="button primary compact" disabled={!device.online} onclick={() => { close(); addProject(id) }}>
                  <FolderPlus size={14} /> 添加项目
                </button>
              {/if}
              <button type="button" class="button quiet compact" onclick={() => void chat(id)}><MessageSquare size={14} /> 打开对话</button>
              <button type="button" class="button quiet compact" onclick={() => manage(id)}><Bot size={14} /> 查看 Agent</button>
            </div>
            {#if admin && overview && (running || queued)}
              <ExecutionTasks {workspace} {overview} botId={id} {refresh} />
            {/if}
            {#each device.projects as project (project.id)}
              {@const channels = workspace.channels.filter(c => c.workspace_id === project.id && c.type !== 'dm' && !c.archived_at)}
              <section class="project" aria-label={project.name}>
                <div class="project-head">
                  <FolderOpen size={15} /><strong>{project.name}</strong>
                  {#if admin || project.created_by === workspace.user?.id}
                    <button type="button" class="icon-button" title="项目设置" aria-label={'编辑项目 ' + project.name} onclick={() => { close(); editProject(project) }}><Pencil size={14} /></button>
                  {/if}
                  {#if device.canBind}<button type="button" class="icon-button" title="新建频道" aria-label={'在 ' + project.name + ' 新建频道'} onclick={() => { close(); newChannel(project.id) }}><Plus size={15} /></button>{/if}
                </div>
                {#if project.work_dir}<code>{project.work_dir}</code>{/if}
                <div class="channels">
                  {#each channels as room (room.id)}
                    <button type="button" class:current={workspace.activeId === room.id} onclick={() => { workspace.select(room.id); close() }}># {room.name}</button>
                  {:else}<small>暂无可见频道</small>{/each}
                </div>
              </section>
            {:else}<small>尚未绑定项目</small>{/each}
          </div>
        {/if}
      </article>
    {:else}
      {#if query}
        <p class="muted">没有匹配的设备或项目。</p>
      {:else}
        <EmptyState icon={Monitor} title="还没有远程设备" description="在 Agent 管理中创建远程设备 Agent，再在目标主机运行 Bridge。">
          {#snippet actions()}
            {#if admin}<button type="button" class="button quiet" onclick={() => { close(); void workspace.settings.open('bridge') }}>查看接入说明</button>{/if}
          {/snippet}
        </EmptyState>
      {/if}
    {/each}
  </div>
</Dialog>

<style>
  .center, .details, .project { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; font-size: 13px; overflow-wrap: anywhere; }
  .toolbar, .actions, .project-head, .runtime, .channels { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  input[type="search"] { width: 100%; padding: 9px 11px; background: var(--field); border: 1px solid var(--stroke); border-radius: 8px; }
  .name small span { white-space: nowrap; }
  .toolbar strong, .project-head strong { margin-right: auto; }
  article { border: 1px solid var(--stroke); border-radius: 10px; background: var(--card); }
  .expanded { border-color: var(--stroke-strong); }
  .identity { border-radius: 10px; display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto; gap: 10px; align-items: center; width: 100%; padding: 12px; text-align: start; color: var(--muted); }
  .identity:hover, .channels button:hover { background: var(--hover); }
  .identity[aria-expanded=true] > :global(svg) { transform: rotate(180deg); }
  .machine { display: grid; place-items: center; width: 34px; height: 34px; background: var(--hover); border-radius: 9px; }
  .online { color: var(--green-text); }
  strong { color: var(--text); }
  small, code { display: block; color: var(--muted); font-size: 12px; }
  .runtime { color: var(--muted); font-size: 12px; }
  .runtime code { flex-basis: 100%; }
  .details { padding: 0 12px 12px; }
  .project { border-top: 1px solid var(--stroke); padding-top: 8px; gap: 5px; }
  .channels button { padding: 4px 9px; background: var(--bg); border-radius: 6px; color: var(--body); }
  .channels .current { color: var(--accent-text); background: var(--active); }
  @media (max-width: 680px) {
    .center button { min-height: 40px; }
    .identity { gap: 6px; padding: 10px; }
    .center input { font-size: 16px; }
    .name small span { display: inline-block; }
  }
</style>
