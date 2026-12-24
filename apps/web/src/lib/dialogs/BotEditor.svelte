<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import {
    MAX_MEMBERSHIP_IDS, botCreateSchema, botPatchSchema, botSchema, botWriteResponseSchema, bridgeDriverSchema, localDriverSchema,
  } from '@chiorim/shared'
  import type {
    Bot, BotWriteResponse, Channel, CreateBotRequest, DriverName, LocalAgentStatus, LocalDriverName,
    PermissionMode, Provider, Workspace as FolderGroup,
  } from '@chiorim/shared'
  import { api, errorText, getLocalAgentStatus } from '$lib/api'
  import BotChannels from './BotChannels.svelte'
  import type { BotTemplate } from '$lib/presets'
  import BotConnection from './BotConnection.svelte'
  import AvatarField from '$lib/components/AvatarField.svelte'
  import SaveBar from '$lib/components/settings/SaveBar.svelte'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  type UiMode = 'local' | 'hermes' | 'bridge' | 'provider'

  let { workspace, initial, template, isAdmin = false, providers, folders, rooms, close, saved }: {
    workspace: Workspace
    initial?: Bot
    template?: BotTemplate
    isAdmin?: boolean
    providers: Provider[]
    folders: FolderGroup[]
    rooms: Channel[]
    close: () => void
    saved: (result: BotWriteResponse) => void
  } = $props()

  const defaultUiMode = untrack((): UiMode => {
    const rawMode = initial?.mode ?? template?.mode ?? (providers.length ? 'provider' : 'bridge')
    const rawDriver = initial?.driver_hint ?? template?.driver_hint
    if (rawMode === 'bridge' && rawDriver === 'hermes') return 'hermes'
    if (!initial && rawMode === 'local' && !isAdmin) return 'bridge'
    return rawMode
  })

  let uiMode = $state<UiMode>(defaultUiMode)
  let name = $state(untrack(() => initial?.user.display_name ?? template?.display_name ?? ''))
  let username = $state(untrack(() => initial?.user.username ?? template?.username ?? ''))
  let avatar = $state(untrack(() => initial?.user.avatar_url ?? template?.avatar_url ?? ''))
  let bio = $state(untrack(() => initial?.user.bio ?? template?.bio ?? ''))
  let trigger = $state<NonNullable<CreateBotRequest['trigger_policy']>>(untrack(() => initial?.trigger_policy ?? 'mention'))
  let provider = $state(untrack(() => initial?.provider_id ?? (providers[0]?.id ?? '')))
  let model = $state(untrack(() => initial?.mode === 'provider' ? initial.model ?? '' : providers[0]?.models[0] ?? ''))
  let cliModel = $state(untrack(() => initial?.mode === 'local' ? initial.model ?? '' : ''))
  let prompt = $state(untrack(() => initial?.system_prompt ?? template?.system_prompt ?? ''))
  let temperature = $state<number | undefined>(untrack(() => initial?.temperature ?? 0.7))
  let context = $state<number | undefined>(untrack(() => initial?.context_limit ?? 20))
  let driver = $state<DriverName | ''>(untrack(() => {
    const initialDriver = initial?.driver_hint ?? template?.driver_hint ?? ''
    if (defaultUiMode === 'local') {
      return localDriverSchema.catch('codex').parse(initialDriver)
    }
    return initialDriver === 'hermes' ? '' : initialDriver
  }))
  let localCwd = $state(untrack(() => initial?.local_cwd ?? ''))
  let permissionMode = $state<PermissionMode>(untrack(() => initial?.permission_mode ?? 'default'))
  let dailyBudget = $state<number | undefined>(untrack(() => initial?.daily_budget_usd ?? undefined))
  let roomIds = $state<string[]>(untrack(() => rooms.filter(room => room.type === 'public' && room.id === workspace.activeId).map(room => room.id)))
  const selectedRooms = $derived.by(() => {
    const selected = new Set(roomIds)
    return rooms.filter(room => selected.has(room.id)).map(room => room.id)
  })
  let checking = $state(false)
  let failedCheck = $state(false)
  let localStatus = $state<LocalAgentStatus | null>(null)
  let error = $state('')
  let uploading = $state(false)
  let busy = $state(false)
  let form: HTMLFormElement

  function formValues() {
    return JSON.stringify([uiMode, name, username, avatar, bio, trigger, provider, model, cliModel, prompt,
      temperature, context, driver, localCwd, permissionMode, dailyBudget, selectedRooms])
  }
  const original = untrack(formValues)
  const dirty = $derived(formValues() !== original)

  $effect(() => busy ? workspace.settings.trackDraft('saving') : undefined)

  async function checkLocal() {
    checking = true
    failedCheck = false
    try { localStatus = await getLocalAgentStatus() }
    catch { failedCheck = true }
    finally { checking = false }
  }

  onMount(() => {
    if (isAdmin && (!initial || initial.mode === 'local')) void checkLocal()
    form.closest('.settings-pane')?.scrollTo(0, 0)
    form.querySelector('h3')?.focus({ preventScroll: true })
  })

  const apiMode = $derived<CreateBotRequest['mode']>(uiMode === 'hermes' ? 'bridge' : uiMode)
  const models = $derived(providers.find(item => item.id === provider)?.models ?? [])
  const localDriver = $derived<LocalDriverName>(
    localDriverSchema.catch('codex').parse(driver),
  )
  const localDriverInfo = $derived(localStatus?.drivers[localDriver])
  const connectionValid = $derived(
    uiMode === 'provider'
      ? Boolean(provider && model.trim())
      : uiMode === 'local'
        ? Boolean(isAdmin && (initial || (!checking && localStatus?.enabled && localDriverInfo?.available)))
        : true,
  )

  const valid = $derived(connectionValid && selectedRooms.length <= MAX_MEMBERSHIP_IDS)

  function onModeChange(next: UiMode) {
    if (next === 'local') driver = localDriver
    uiMode = next
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault()
    if (!valid || busy || uploading) return
    busy = true
    error = ''
    try {
      const profile = {
        display_name: name, avatar_url: avatar.trim() || null, bio, trigger_policy: trigger,
        daily_budget_usd: dailyBudget ?? null,
      }
      const settings = uiMode === 'provider'
        ? { provider_id: provider, model, system_prompt: prompt, temperature, context_limit: context }
        : uiMode === 'local'
          ? {
            driver_hint: localDriver,
            model: cliModel.trim() || null,
            local_cwd: localCwd.trim() || null,
            permission_mode: permissionMode,
          }
          : uiMode === 'hermes'
            ? { driver_hint: 'hermes' as const }
            : { driver_hint: (driver && driver !== 'hermes' ? driver : null) }
      const bot = initial
        ? await api('/bots/' + initial.user_id, botSchema, 'PATCH', botPatchSchema.parse({ ...profile, ...settings }))
        : await api('/bots', botWriteResponseSchema, 'POST', botCreateSchema.parse({
          ...profile, ...settings, username: username.trim().toLowerCase(), mode: apiMode, channel_ids: selectedRooms,
        }))
      saved(bot)
    } catch (failure) { error = errorText(failure) } finally { busy = false }
  }
</script>

<form bind:this={form} class="stack-form editor-card" onsubmit={submit}>
  <h3 tabindex="-1">{initial ? '编辑 ' + initial.user.display_name : template ? `创建 · ${template.label}` : '创建 Agent'}</h3>

  <BotConnection value={uiMode} locked={Boolean(initial)} admin={isAdmin} enabled={localStatus?.enabled}
    count={providers.length} select={onModeChange} />

  <div class="form-row two">
    <label>显示名称<input bind:value={name} required maxlength={100} placeholder="例如：Codex" /></label>
    <label>用户名（@提及用）<input bind:value={username} readonly={Boolean(initial)} required minlength={2} maxlength={32}
      placeholder="小写字母、数字、_ 或 -" autocapitalize="none" spellcheck={false} /></label>
  </div>

  {#if uiMode === 'provider'}
    <div class="form-row two">
      <label>Provider
        <select value={provider} required onchange={event => {
          provider = event.currentTarget.value
          model = providers.find(item => item.id === provider)?.models[0] ?? ''
        }}>
          <option value="">选择 Provider</option>
          {#each providers as item (item.id)}<option value={item.id}>{item.name}</option>{/each}
        </select>
      </label>
      <label>模型
        <input bind:value={model} list="chior-bot-models" placeholder="选择或手动输入模型 ID" required maxlength={256} />
        <datalist id="chior-bot-models">{#each models as item (item)}<option value={item}></option>{/each}</datalist>
      </label>
    </div>
    {#if !providers.length}
      <p class="muted">尚未配置模型服务。
        {#if isAdmin}<button class="button quiet compact" type="button" onclick={() => void workspace.settings.open('providers')}>前往添加服务商</button>
        {:else}请联系管理员添加服务商。{/if}
      </p>
    {/if}
    <label>系统提示词<textarea bind:value={prompt} rows="3" maxlength={60000} placeholder="可选：给这个 Bot 设定角色与回复风格"></textarea></label>
    <div class="form-row two">
      <label>采样温度<input type="number" bind:value={temperature} min="0" max="2" step="0.01" required /></label>
      <label>上下文条数<input type="number" bind:value={context} min="1" max="100" step="1" required /></label>
    </div>
  {:else if uiMode === 'local'}
    {#if localStatus?.enabled !== false}
      <div class="form-row two">
        <label>本机 CLI 驱动
          <select bind:value={driver}>
            {#each localDriverSchema.options as item}
              {@const info = localStatus?.drivers[item]}
              <option value={item}>
                {item}{info ? (info.available ? ' · ✓ 已就绪' : ` · 未检测到 ${info.binary}`) : ''}
              </option>
            {/each}
          </select>
        </label>
        <label>执行权限模式
          <select bind:value={permissionMode}>
            <option value="default">{localDriver === 'pi' ? 'default（只读工具）' : 'default（默认工作区权限）'}</option>
            <option value="auto">auto（自动批准编辑与命令）</option>
            <option value="readonly">readonly（只读分析，禁止写入）</option>
          </select>
        </label>
      </div>

      {#if localDriver === 'pi'}
        <p class="muted">Pi 默认只启用读取和检索工具。自动模式允许执行命令和写入文件，不提供系统沙箱，仅用于可信频道。</p>
      {/if}
    {/if}
    {#if checking}
      <p class="muted" role="status">正在检测服务器上的 CLI…</p>
    {:else if failedCheck || !localStatus?.enabled || !localDriverInfo?.available}
      <div class="connection-help" role="status">
        <span>{failedCheck ? '无法检测服务器上的 CLI。' : !localStatus?.enabled ? '服务器已关闭本机执行。' : '服务器未检测到 ' + localDriver + '。'}
          {#if !initial}如果 CLI 在另一台电脑或 Docker 宿主机上，请用远程设备接入。{/if}</span>
        <div class="row-actions">
          <button class="button quiet compact" type="button" onclick={() => void checkLocal()}>重新检测</button>
          {#if !initial}<button class="button quiet compact" type="button" onclick={() => onModeChange('bridge')}>改用远程设备</button>{/if}
        </div>
      </div>
    {:else if localStatus}
      <p class="muted break-text">
        服务端将在 <code>{localStatus.hostname}</code> 直接调用 <code>{localDriverInfo?.path ?? localDriverInfo?.binary ?? localDriver}</code>，无需安装 <code>chior-bridge</code>。
      </p>
    {/if}

    {#if localStatus?.enabled !== false}
      <div class="form-row two">
        <label>默认工作目录（可选）
          <input bind:value={localCwd} maxlength={4096} spellcheck={false}
            placeholder={localStatus?.default_cwd ?? '留空使用服务端默认目录'} />
        </label>
        <label>指定模型（可选）
          <input bind:value={cliModel} maxlength={256} spellcheck={false} placeholder="留空使用 CLI 默认模型" />
        </label>
      </div>
    {/if}
  {:else if uiMode === 'hermes'}
    <p class="muted">
      Hermes 使用独立的原生平台插件（<code>packages/hermes-adapter</code>）接入，<strong>无需安装 <code>chior-bridge</code></strong>。创建后会签发一次性 <code>CHLORIM_BOT_TOKEN</code>，填进 <code>~/.hermes/.env</code> 并启用插件即可双向收发、流式回复与 Cron 主动推送。
    </p>
  {:else}
    <label>远程设备驱动类型
      <select bind:value={driver}>
        <option value="">默认（codex）</option>
        {#each bridgeDriverSchema.options as item}<option value={item}>{item}</option>{/each}
      </select>
    </label>
    <p class="muted">创建后会生成一次性 Token 与 <code>chior-bridge</code> 连接命令，适合接入另一台电脑或 Docker 宿主机上的 CLI Agent。</p>
  {/if}

  <div class="form-row two">
    <label>触发策略
      <select bind:value={trigger}>
        <option value="mention">仅 @提及（推荐，防刷屏）</option>
        <option value="always">频道内每条消息都响应</option>
        <option value="dm_only">仅私聊响应</option>
      </select>
    </label>
    <label>每日费用熔断上限（USD，可选）
      <input type="number" bind:value={dailyBudget} min="0" max="10000" step="0.5" placeholder="留空表示不限额" />
    </label>
  </div>

  <details>
    <summary>头像与简介</summary>
    <AvatarField bind:value={avatar} {name} kind="bot" onbusy={(value) => { uploading = value }} />

    <label>简介<textarea bind:value={bio} rows="2" maxlength={2000} placeholder="介绍这个 Bot 擅长做什么"></textarea></label>
  </details>

  {#if !initial && rooms.length}
    <BotChannels {rooms} {folders} active={workspace.activeId} ids={selectedRooms} change={ids => { roomIds = ids }} />
  {/if}

  {#if error}<p class="form-error" role="alert">{error}</p>{/if}

  <SaveBar {workspace} {dirty} busy={busy || uploading} canSave={valid} allowPristine={!initial}
    saveLabel={initial ? '保存修改' : '创建 Agent'} onSave={() => form.requestSubmit()} onReset={close} />
</form>

<style>
  form { grid-template-columns: minmax(0, 1fr); gap: 12px; }
  h3:focus { outline: none; }
  summary { cursor: pointer; font-size: 13px; color: var(--accent-text); }
  details[open] summary, details :global(.avatar-picker-block) { margin-bottom: 10px; }
  .connection-help { display: grid; gap: 6px; font-size: 12px; padding: 10px; background: var(--card); border-radius: 8px; }
</style>
