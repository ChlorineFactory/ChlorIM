<script lang="ts">
  import { onMount } from 'svelte'
  import { FlaskConical, Plus, Server, Trash2 } from 'lucide-svelte'
  import { providerCreateSchema, providerDiscoverySchema, providerListSchema, providerPatchSchema, providerSchema, providerTestResponseSchema, providerTypeSchema } from '@chiorim/shared'
  import type { CreateProviderRequest, Provider } from '@chiorim/shared'
  import { api, errorText, remove } from '$lib/api'
  import SaveBar from '$lib/components/settings/SaveBar.svelte'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace, admin }: { workspace: Workspace; admin: boolean } = $props()
  let providers = $state<Provider[]>([])
  let selected = $state<Provider | 'new' | null>(null)
  let type = $state<CreateProviderRequest['type']>('openai_compat')
  let name = $state('')
  let base = $state('')
  let key = $state('')
  let clearKey = $state(false)
  let models = $state('')
  let hermes = $state(false)
  let found = $state<string[]>([])
  let discoveryFor = $state('')
  let discovered = $state(false)
  let picked = $state<string[]>([])
  let modelQuery = $state('')
  let busy = $state(false)
  let error = $state('')
  let form = $state<HTMLFormElement>()
  let savedValues = $state('')
  const dirty = $derived(formValues() !== savedValues)
  const parsedModels = $derived([...new Set(models.split(/[,\n]/).map(model => model.trim()).filter(Boolean))])
  const endpoint = $derived(JSON.stringify([type, base.trim(), key, clearKey]))
  const needsKey = $derived(selected && selected !== 'new' && selected.has_api_key && !clearKey && !key &&
    (selected.type !== type || selected.base_url.replace(/\/+$/, '') !== base.trim().replace(/\/+$/, '')))
  const hasCatalog = $derived(discovered && discoveryFor === endpoint)
  const query = $derived(modelQuery.trim())
  const available = $derived(hasCatalog ? found.filter(model => model.toLowerCase().includes(query.toLowerCase())) : [])

  function formValues() {
    return JSON.stringify([type, name, base, key, clearKey, models, hermes])
  }

  async function action(task: () => Promise<unknown>) {
    busy = true
    error = ''
    try { await task() } catch (failure) { error = errorText(failure) } finally { busy = false }
  }

  onMount(() => { void action(async () => { providers = await api('/providers', providerListSchema) }) })

  function edit(provider: Provider | 'new' | null) {
    selected = provider
    const item = provider === 'new' ? null : provider
    type = item?.type ?? 'openai_compat'
    name = item?.name ?? ''
    base = item?.base_url ?? ''
    key = ''
    clearKey = false
    models = item?.models.join('\n') ?? ''
    hermes = item?.hermes_session_header ?? false
    found = []
    discovered = false
    picked = []
    modelQuery = ''
    error = ''
    savedValues = formValues()
  }

  async function switchEditor(provider: Provider | 'new') {
    if (await workspace.settings.canLeave()) edit(provider)
  }

  async function save(event: SubmitEvent) {
    event.preventDefault()
    if (needsKey) return
    await action(async () => {
      const fields = {
        type, name, base_url: base.trim(), models: parsedModels, hermes_session_header: hermes,
        api_key: clearKey ? '' : key || undefined,
      }
      const existing = selected && selected !== 'new' ? selected : undefined
      const provider = existing
        ? await api('/providers/' + existing.id, providerSchema, 'PATCH', providerPatchSchema.parse(fields))
        : await api('/providers', providerSchema, 'POST', providerCreateSchema.parse(fields))
      providers = [...providers.filter(item => item.id !== provider.id), provider].sort((a, b) => a.name.localeCompare(b.name))
      edit(provider)
      workspace.toast('Provider 已保存', 'success')
    })
  }

  function testConnection() {
    if (!selected) return
    const requested = endpoint
    discovered = false
    picked = []
    return action(async () => {
      const payload = providerDiscoverySchema.parse({
        type, base_url: base.trim(), api_key: clearKey ? '' : key || undefined,
        provider_id: selected && selected !== 'new' ? selected.id : undefined,
      })
      const result = await api('/providers/discover', providerTestResponseSchema, 'POST', payload)
      if (requested !== endpoint) return
      found = [...new Set(result.models.map(model => model.trim()).filter(model => model && model.length <= 256))]
      discoveryFor = requested
      discovered = true
      workspace.toast(found.length ? `连接成功，发现 ${found.length} 个模型` : '连接成功', 'success')
    })
  }

  function addModels(additions: string[]) {
    const combined = [...new Set([...parsedModels, ...additions])]
    if (combined.length > 100) { error = '最多可保存 100 个常用模型。'; return }
    models = combined.join('\n')
    error = ''
    picked = []
    modelQuery = ''
    workspace.toast('模型已加入表单，点「保存」生效', 'info')
  }

  function pickModel(model: string, checked: boolean) {
    picked = checked ? [...picked, model] : picked.filter(item => item !== model)
  }

  async function deleteProvider(provider: Provider) {
    const ok = await workspace.confirm({
      title: `删除 ${provider.name}`,
      description: '使用该 Provider 的模型 Bot 将失去上游连接，需要重新绑定 Provider。',
      confirmLabel: '删除',
      danger: true,
    })
    if (!ok) return
    await action(async () => {
      await remove('/providers/' + provider.id)
      providers = providers.filter(item => item.id !== provider.id)
      edit(null)
      workspace.toast('Provider 已删除', 'info')
    })
  }
</script>

<div class="settings-stack">
  <div class="manager-toolbar">
    <span><Server size={16} /> 共 {providers.length} 个上游 Provider</span>
    {#if admin}
      <button class="button primary" type="button" disabled={busy} onclick={() => void switchEditor('new')}>
        <Plus size={15} /> 新增 Provider
      </button>
    {/if}
  </div>

  {#if error}<p class="form-error" role="alert">{error}</p>{/if}

  {#if selected && admin}
    <form bind:this={form} class="stack-form editor-card" onsubmit={save}>
      <h3>{selected === 'new' ? '新增 Provider' : '编辑 ' + selected.name}</h3>
      <div class="form-row two">
        <label>名称<input bind:value={name} maxlength={100} required placeholder="例如：OpenRouter / 本地 Ollama / Hermes" /></label>
        <label>接口类型
          <select bind:value={type}>
            {#each providerTypeSchema.options as kind}<option value={kind}>{kind}</option>{/each}
          </select>
        </label>
      </div>
      <label>Base URL<input type="url" bind:value={base} placeholder="https://api.openai.com/v1" required /></label>
      <label>API Key
        <input type="password" bind:value={key} autocomplete="off" disabled={clearKey}
          placeholder={needsKey ? '请重新填写密钥' : selected !== 'new' && selected.has_api_key ? '留空则保留现有密钥' : '按上游配置填写（本地 Ollama 可留空）'} />
      </label>
      {#if needsKey}<p class="form-error">服务地址或接口类型已变更，请重新填写密钥或明确清除旧密钥。</p>{/if}
      {#if selected !== 'new' && selected.has_api_key}
        <label class="check-row"><input type="checkbox" bind:checked={clearKey} /> 清除已保存的密钥</label>
      {/if}
      <label class="check-row"><input type="checkbox" bind:checked={hermes} /> 附带 X-Hermes-Session-Id（接入 Hermes API Server 时开启）</label>
      <label>常用模型<textarea bind:value={models} rows="3" placeholder="每行一个模型 ID"></textarea></label>
      <div class="provider-model-picker">
        <label>添加模型
          <input bind:value={modelQuery} maxlength={256} placeholder="筛选上游模型，或输入模型 ID" spellcheck={false}
            onkeydown={(event) => { if (event.key === 'Enter' && !event.isComposing) event.preventDefault() }} />
        </label>
        <div class="row-actions">
          <button class="button quiet compact" type="button" disabled={busy || !base.trim()} onclick={testConnection}>
            <FlaskConical size={15} /> {busy ? '正在处理…' : '拉取上游模型'}
          </button>
          <button class="button quiet compact" type="button"
            disabled={busy || !query || query.includes(',') || parsedModels.includes(query)} onclick={() => addModels([query])}>
            <Plus size={15} /> 添加此模型 ID
          </button>
        </div>
      </div>

      {#if hasCatalog}
        <fieldset class="choice-list"><legend>上游模型（{found.length}）</legend>
          {#each available as model (model)}
            <label class="check-row">
              <input type="checkbox" checked={picked.includes(model)} disabled={parsedModels.includes(model)}
                onchange={(event) => pickModel(model, event.currentTarget.checked)} />
              <span>{model}</span>{#if parsedModels.includes(model)}<small>已加入</small>{/if}
            </label>
          {:else}
            <p class="muted">{found.length ? '没有匹配的上游模型。' : '上游没有返回模型列表，可手动添加模型 ID。'}</p>
          {/each}
          {#if found.length}
            <button class="button quiet compact" type="button" disabled={busy || !picked.length} onclick={() => addModels(picked)}>加入已选模型</button>
          {/if}
        </fieldset>
      {/if}
      <SaveBar {workspace} {dirty} {busy} canSave={!needsKey} onSave={() => form?.requestSubmit()} onReset={() => edit(null)} />
    </form>
  {/if}

  <div class="manage-list">
    {#each providers as provider (provider.id)}
      <article class="manage-card">
        <div class="manage-card-top"><strong>{provider.name}</strong><code>{provider.type}</code></div>
        <p class="muted break-text">{provider.base_url}</p>
        <p class="muted">密钥：{provider.has_api_key ? provider.api_key_masked : '未配置'} · Hermes 会话头：{provider.hermes_session_header ? '开启' : '关闭'}</p>
        {#if provider.models.length}
          <div class="model-tags">{#each provider.models as model}<code>{model}</code>{/each}</div>
        {/if}
        {#if admin}
          <div class="row-actions">
            <button class="button quiet compact" type="button" disabled={busy} onclick={() => void switchEditor(provider)}>编辑</button>
            <button class="icon-button danger-on-hover" type="button" title="删除 Provider" aria-label={'删除 ' + provider.name}
              disabled={busy} onclick={() => void deleteProvider(provider)}><Trash2 size={15} /></button>
          </div>
        {/if}
      </article>
    {:else}
      <p class="muted">暂无 Provider。{admin ? '点击右上角添加一个模型提供商即可创建模型 Bot。' : '请联系管理员配置上游模型提供商。'}</p>
    {/each}
  </div>
</div>

<style>
  .provider-model-picker { display: grid; gap: 6px; }
  .provider-model-picker .row-actions { flex-wrap: wrap; }
</style>
