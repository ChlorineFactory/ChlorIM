<script lang="ts">
  import { onMount } from 'svelte'
  import { messageMentions, providerReasoningEfforts, sessionModelOptionSchema, sessionModelOptionsSchema, sessionModelUpdateSchema } from '@chiorim/shared'
  import type { ReasoningEffort, SessionModelOption, SessionModelSelection } from '@chiorim/shared'
  import { api, errorText } from '$lib/api'
  import type { Workspace } from '$lib/stores/workspace.svelte'
  import Dialog from './Dialog.svelte'

  let { workspace, channel, thread, text, close }: {
    workspace: Workspace; channel: string; thread: string | null; text: string; close: () => void
  } = $props()

  const descriptions: Record<string, string> = {
    off: '关闭', none: '关闭', minimal: '最少', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高', ultra: '超高',
  }

  let options = $state<SessionModelOption[]>([])
  let selectedId = $state('')
  let query = $state('')
  let confirming = $state(false)
  let model = $state('')
  let effort = $state<ReasoningEffort | ''>('')
  let loading = $state(true)
  let busy = $state(false)
  let loadingCatalog = $state('')
  let error = $state('')
  let lifetime: AbortController
  let catalogRequest: AbortController | undefined
  const selected = $derived(options.find(option => option.bot_id === selectedId))
  const catalog = $derived(selected?.provider_type
    ? selected.models.map(id => ({ id, label: id })) : selected?.runtime_models ?? [])
  const term = $derived(query.trim().toLowerCase())
  const filtered = $derived(term ? catalog.filter(item => (item.label + ' ' + item.id).toLowerCase().includes(term)) : catalog)
  const current = $derived(catalog.find(item => item.id === model))
  const defaultModelLabel = $derived(selected?.runtime_models.find(item => item.id === selected?.default_model)?.label ?? selected?.default_model)
  const efforts = $derived(selected ? choices(selected, model) : [])
  const dirty = $derived(!!selected && (model.trim() !== (selected.selection.model ?? '') || effort !== (selected.selection.reasoning_effort ?? '')))
  const modelUnavailable = $derived(Boolean(model && !selected?.models.includes(model)))

  const canSave = $derived(selected?.catalog_status === 'ready' && dirty && !modelUnavailable && (!effort || efforts.includes(effort)))

  async function canLeave() {
    if (busy || confirming) return false
    if (!dirty) return true
    confirming = true
    try {
      return await workspace.confirm({
        title: '放弃模型设置？', description: '尚未保存对 @' + selected?.username + ' 的模型或思考等级修改。',
        confirmLabel: '放弃修改', danger: true,
      })
    } finally { confirming = false }
  }

  async function switchAgent(input: HTMLSelectElement) {
    const next = options.find(option => option.bot_id === input.value)
    input.value = selectedId
    if (next && next !== selected && await canLeave()) select(next)
  }

  function choices(option: SessionModelOption, value: string) {
    if (option.provider_type) return providerReasoningEfforts(option.provider_type, value.trim() || option.default_model || '')
    return option.runtime_models.find(item => item.id === (value || option.default_model))?.reasoning_efforts ?? []
  }

  function select(option: SessionModelOption | undefined) {
    catalogRequest?.abort()
    loadingCatalog = ''
    query = ''
    selectedId = option?.bot_id ?? ''
    model = option?.selection.model ?? ''
    effort = option?.selection.reasoning_effort ?? ''
    error = ''
    if (option?.catalog_status === 'unloaded') void loadCatalog(option.bot_id)
  }

  function settingsUrl(botId?: string) {
    const query = new URLSearchParams()
    if (thread) query.set('thread_root_id', thread)
    if (botId) query.set('bot_id', botId)
    return `/channels/${channel}/session-models${query.size ? '?' + query : ''}`
  }

  async function loadCatalog(botId: string) {
    catalogRequest?.abort()
    const request = new AbortController()
    catalogRequest = request
    loadingCatalog = botId
    error = ''
    try {
      const [updated] = await api(settingsUrl(botId), sessionModelOptionsSchema, 'GET', undefined, request.signal)
      if (request.signal.aborted) return
      if (!updated) throw new Error('此 Bot 已离开会话。')
      options = options.map(option => option.bot_id === botId ? updated : option)
      if (selectedId === botId) {
        model = updated.selection.model ?? ''
        effort = updated.selection.reasoning_effort ?? ''
      }
    } catch (failure) {
      if (!request.signal.aborted && selectedId === botId) error = errorText(failure)
    } finally {
      if (catalogRequest === request) loadingCatalog = ''
    }
  }

  async function load() {
    loading = true
    error = ''
    try {
      options = await api(settingsUrl(), sessionModelOptionsSchema, 'GET', undefined, lifetime.signal)
      const names = messageMentions(text)
      const mentioned = options.filter(option => names.has(option.username.toLowerCase()))
      const available = (option: SessionModelOption) => option.catalog_status === 'ready' || option.catalog_status === 'unloaded'
      select(mentioned.find(available) ?? mentioned[0] ?? options.find(available) ?? options[0])
    } catch (failure) {
      if (!lifetime.signal.aborted) error = errorText(failure)
    } finally { loading = false }
  }

  onMount(() => {
    lifetime = new AbortController()
    void load()
    return () => { lifetime.abort(); catalogRequest?.abort() }
  })

  function changeModel(value: string) {
    model = value
    if (selected && effort && !choices(selected, value).includes(effort)) effort = ''
  }

  async function save(selection: SessionModelSelection) {
    if (!selected || busy) return
    busy = true
    error = ''
    try {
      const payload = sessionModelUpdateSchema.parse({ ...selection, thread_root_id: thread })
      const updated = await api(`/channels/${channel}/session-models/${selected.bot_id}`, sessionModelOptionSchema, 'PUT', payload)
      if (lifetime.signal.aborted) return
      options = options.map(option => option.bot_id === updated.bot_id ? updated : option)
      select(updated)
      workspace.toast('已保存会话模型设置', 'success')
    } catch (failure) {
      if (!lifetime.signal.aborted) error = errorText(failure)
    } finally { busy = false }
  }
</script>

<Dialog title="会话模型与思考" close={async () => { if (await canLeave()) close() }}>
  {#if error}<p class="form-error" role="alert">{error}</p>{/if}
  {#if loading}
    <p class="muted" role="status">正在加载模型设置…</p>
  {:else if !selected}
    {#if error}<button class="button quiet" type="button" onclick={load}>重试</button>
    {:else}<p class="muted">此会话暂无 Bot 或 Agent。</p>{/if}
  {:else}
    <form class="stack-form" onsubmit={(event) => {
      event.preventDefault()
      if (canSave) void save({ model: model || null, reasoning_effort: effort || null })
    }}>
      <p class="muted">只应用于你在{thread ? '此 Thread' : '此会话'}触发的后续回复。</p>
      <label>Bot 或 Agent
        <select value={selectedId} disabled={busy} onchange={(event) => void switchAgent(event.currentTarget)}>
          {#each options as option (option.bot_id)}
            <option value={option.bot_id}>{option.display_name} (@{option.username})</option>
          {/each}
        </select>
      </label>
      {#if loadingCatalog === selectedId}
        <p class="muted" role="status">正在读取运行端的模型列表…</p>
      {:else if selected.catalog_status === 'ready'}
        {#if catalog.length > 8}
          <label>搜索模型
            <input type="search" bind:value={query} placeholder="按名称或模型 ID 搜索" disabled={busy}
              onkeydown={event => { if (event.key === 'Enter') event.preventDefault() }} />
          </label>
          {#if term}<small class="muted" role="status">{filtered.length ? '匹配 ' + filtered.length + ' 个模型' : '没有匹配的模型，当前选择未更改'}</small>{/if}
        {/if}
        <label>模型
          <select value={model} disabled={busy} onchange={(event) => changeModel(event.currentTarget.value)}>
            <option value="">使用默认模型{defaultModelLabel ? `（${defaultModelLabel}）` : ''}</option>
            {#if current && !filtered.includes(current)}<option value={model}>{current.label}（已选）</option>{/if}
            {#each filtered as item (item.id)}<option value={item.id}>{item.label}</option>{/each}
            {#if modelUnavailable}<option value={model} disabled>{model}（当前不可用）</option>{/if}
          </select>
        </label>
        {#if !selected.models.length}<p class="muted">此运行端只提供默认模型。</p>{/if}
        <label>思考等级
          <select bind:value={effort} disabled={busy || !efforts.length}>
            <option value="">使用默认等级</option>
            {#each efforts as level (level)}<option value={level}>{descriptions[level] ?? level}</option>{/each}
            {#if effort && !efforts.includes(effort)}<option value={effort} disabled>{descriptions[effort] ?? effort}（当前模型不支持）</option>{/if}
          </select>
          {#if !efforts.length}<small class="muted">此模型使用上游默认思考设置。</small>{/if}
        </label>
      {:else}
        {#if selected.catalog_status === 'offline'}
          <p class="muted">运行端当前离线。连接后即可读取可用模型。</p>
        {:else if selected.catalog_status === 'unsupported'}
          <p class="muted">{selected.driver === 'hermes' ? '当前 Hermes 接入在 Hermes 会话内管理模型。' : '当前接入没有提供模型目录。'}</p>
        {:else}
          <p class="muted">暂时读不到模型列表。</p>
        {/if}
        {#if selected.catalog_status !== 'unsupported'}
          <button class="button quiet self-start" type="button" onclick={() => void loadCatalog(selectedId)}>重新读取</button>
        {/if}
      {/if}
      <div class="row-actions">
        {#if selected.selection.model || selected.selection.reasoning_effort}
          <button class="button quiet" type="button" disabled={busy || loadingCatalog === selectedId} onclick={() => void save({ model: null, reasoning_effort: null })}>恢复默认</button>
        {/if}
        {#if selected.catalog_status === 'ready' && loadingCatalog !== selectedId}
          <button class="button primary" type="submit" disabled={busy || !canSave}>保存会话设置</button>
        {/if}
      </div>
    </form>
  {/if}
</Dialog>

<style>
  form label { min-width: 0; grid-template-columns: minmax(0, 1fr); }
  @media (max-width: 680px) {
    form label :is(input, select) { min-height: 42px; font-size: 16px; }
  }
</style>
