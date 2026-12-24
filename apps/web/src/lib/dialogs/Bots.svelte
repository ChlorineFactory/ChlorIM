<script lang="ts">
  import { onMount } from 'svelte'
  import {
    Bot as BotIcon, KeyRound, Pause, Play, Plus, RotateCcw, Trash2,
  } from 'lucide-svelte'
  import { botCredentialsSchema, botListSchema, botPatchSchema, botSchema, providerListSchema } from '@chiorim/shared'
  import type { Bot, BotCredentials, BotWriteResponse, Provider } from '@chiorim/shared'
  import { api, clearBotSessions, errorText, remove } from '$lib/api'
  import { BOT_TEMPLATES } from '$lib/presets'
  import type { BotTemplate } from '$lib/presets'
  import Avatar from '$lib/components/Avatar.svelte'
  import BotCredentialsCard from './BotCredentialsCard.svelte'
  import BotEditor from './BotEditor.svelte'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace }: { workspace: Workspace } = $props()
  let bots = $state<Bot[]>([])
  let providers = $state<Provider[]>([])
  let form = $state<Bot | 'new' | null>(null)
  let template = $state<BotTemplate | undefined>(undefined)
  let credentials = $state<(BotCredentials & { isHermes?: boolean }) | null>(null)
  let busy = $state(false)
  let error = $state('')
  let query = $state('')
  let filter = $state('all')
  const focusedId = $derived(workspace.settings.intent?.botId)
  const filtered = $derived.by(() => {
    const term = query.trim().toLowerCase()
    const members = new Map(workspace.allMembers.map(member => [member.id, member]))
    return bots.flatMap(bot => {
      if (focusedId && bot.user_id !== focusedId) return []
      const member = members.get(bot.user_id)
      const runtime = member?.bot?.runtime_meta
      const isDisabled = member?.disabled ?? bot.user.disabled
      const online = workspace.connection === 'connected' && !isDisabled && (member?.online ?? bot.online)
      const status = isDisabled ? 'disabled' : workspace.connection !== 'connected' ? 'unknown' : online ? 'online' : 'offline'
      if (filter !== 'all' && filter !== status) return []
      const fields = [bot.user.display_name, '@' + bot.user.username, bot.model, bot.driver_hint, runtime?.driver, runtime?.hostname]
      if (term && !fields.some(value => value?.toLowerCase().includes(term))) return []
      return [{ bot, member, isDisabled, online, status }]
    })
  })
  function clearFilter() {
    workspace.settings.intent = null
    query = ''
    filter = 'all'
  }
  const visibleRooms = $derived(workspace.channels.filter(room => room.type !== 'dm' && !room.archived_at))

  async function action(task: () => Promise<unknown>) {
    busy = true
    error = ''
    try { await task() } catch (failure) { error = errorText(failure) } finally { busy = false }
  }

  function load() {
    return action(async () => {
      const [botList, providerList] = await Promise.all([api('/bots', botListSchema), api('/providers', providerListSchema)])
      bots = botList
      providers = providerList
    })
  }
  onMount(() => { void load() })

  async function begin(bot: Bot | 'new', preset?: BotTemplate) {
    if (!await workspace.settings.canLeave()) return
    form = bot
    template = preset
    credentials = null
    error = ''
  }

  function saved(result: BotWriteResponse) {
    const created = form === 'new'
    if (created) clearFilter()
    const { bot_token, connect_command, ...bot } = result
    bots = [...bots.filter(row => row.user_id !== bot.user_id), bot]
    form = null
    template = undefined
    if (bot_token && connect_command) {
      const isHermes = bot.driver_hint === 'hermes'
      credentials = { bot_token, connect_command, isHermes }
      workspace.toast(isHermes ? 'Hermes 账号已创建，请复制下方配置填入 ~/.hermes/.env' : '远程设备 Agent 已创建，请复制下方一次性连接命令', 'success')
    } else if (created && bot.mode === 'local') {
      workspace.toast('本机直连 Agent 已创建并就绪，无需安装 Bridge', 'success')
    } else {
      workspace.toast('Agent 已保存', 'success')
    }
    if (workspace.connection !== 'connected') void workspace.syncLists().catch(err => workspace.report(err))
  }

  async function toggleDisable(bot: Bot) {
    const nextDisabled = !bot.user.disabled
    const ok = await workspace.confirm({
      title: nextDisabled ? `停用 ${bot.user.display_name}` : `重新启用 ${bot.user.display_name}`,
      description: nextDisabled ? '停用后该 Bot 将不再响应消息，已连接的 Bridge 会断开，但历史聊天记录完整保留。' : '启用后该 Bot 将恢复响应。',
      confirmLabel: nextDisabled ? '停用' : '启用',
      danger: nextDisabled,
    })
    if (!ok) return
    await action(async () => {
      const updated = await api(`/bots/${bot.user_id}`, botSchema, 'PATCH', botPatchSchema.parse({ disabled: nextDisabled }))
      bots = bots.map(row => row.user_id === updated.user_id ? updated : row)
      workspace.toast(nextDisabled ? 'Bot 已停用' : 'Bot 已重新启用', 'info')
    })
  }

  async function resetSessions(bot: Bot) {
    const ok = await workspace.confirm({
      title: `重置 ${bot.user.display_name} 的全部会话`,
      description: '将清除该 Bot 在所有频道和 Thread 中的上游会话 ID（如 Codex / Claude / Pi / Hermes / agy 会话记忆）。',
      confirmLabel: '清除会话',
    })
    if (!ok) return
    await action(async () => {
      const result = await clearBotSessions(bot.user_id)
      workspace.toast(`已清除 ${result.cleared} 个上游会话`, 'success')
    })
  }

  async function rotate(bot: Bot) {
    const isHermes = bot.driver_hint === 'hermes'
    const ok = await workspace.confirm({
      title: isHermes ? '轮换 Hermes Token' : '轮换 Bridge Token',
      description: isHermes
        ? `轮换 ${bot.user.display_name} 的 Token 后，当前 Hermes 插件连接会立即断开，需要更新 ~/.hermes/.env 中的 CHLORIM_BOT_TOKEN。`
        : `轮换 ${bot.user.display_name} 的 Token 后，当前本机 Bridge 连接会立即断开，需要使用新命令重新添加。`,
      confirmLabel: '确认轮换',
      danger: true,
    })
    if (!ok) return
    await action(async () => {
      const next = await api(`/bots/${bot.user_id}/rotate-token`, botCredentialsSchema, 'POST')
      credentials = { ...next, isHermes }
      form = null
      workspace.toast('新 Token 已签发', 'success')
    })
  }

  async function deleteBot(bot: Bot) {
    const ok = await workspace.confirm({
      title: `移除 ${bot.user.display_name}`,
      description: '将删除此 Bot 配置、Bridge 凭据和私聊频道，但群聊中的历史消息和人类 Thread 会安全保留。',
      confirmLabel: '确认移除',
      danger: true,
    })
    if (!ok) return
    await action(async () => {
      await remove(`/bots/${bot.user_id}`)
      bots = bots.filter(row => row.user_id !== bot.user_id)
      if (focusedId) clearFilter()
      form = null
      credentials = null
      await workspace.syncLists()
      workspace.toast('Bot 已移除（群聊历史已保留）', 'info')
    })
  }

  $effect(() => busy && bots.length ? workspace.settings.trackDraft('saving') : undefined)
</script>

<div class="settings-stack">
  {#if error}
    <div class="form-error" role="alert">{error}
      <button type="button" class="button quiet compact" disabled={busy} onclick={() => void load()}>刷新列表</button>
    </div>
  {/if}
  {#if credentials}
    <BotCredentialsCard {workspace} {credentials} done={() => { credentials = null }} />
  {:else if form}
    <BotEditor {workspace} initial={form === 'new' ? undefined : form} {template} isAdmin={Boolean(workspace.user?.is_admin)} {providers}
      folders={workspace.workspaces} rooms={visibleRooms} close={() => { form = null; template = undefined }} {saved} />
  {:else}
    <div class="manager-toolbar">
      <span><BotIcon size={16} /> 共 {bots.length} 个 Agent</span>
      <button class="button primary" type="button" disabled={busy} onclick={() => begin('new')}>
        <Plus size={15} /> 创建 Agent
      </button>
    </div>

    {#if focusedId}
      <button type="button" class="button quiet" onclick={clearFilter}>查看全部 Agent</button>
    {:else if bots.length}
      <div class="agent-filter">
        <input type="search" aria-label="搜索 Agent" placeholder="搜索名称、主机、驱动或模型…" bind:value={query} />
        <select aria-label="Agent 状态" bind:value={filter}>
          <option value="all">全部状态</option>
          <option value="online">在线</option>
          <option value="offline">离线</option>
          <option value="disabled">已停用</option>
        </select>
      </div>
    {/if}

    {#if !focusedId && !query && filter === 'all'}
      <details class="template-strip" open={!bots.length}>
        <summary class="template-label">从模板快速创建</summary>
        <div class="template-grid">
          {#each BOT_TEMPLATES as item (item.id)}
            <button type="button" disabled={busy} class="template-card" onclick={() => begin('new', item)}>
              <Avatar user={{ id: item.id, display_name: item.display_name, avatar_url: item.avatar_url, kind: 'bot' }} size={28} />
              <span>
                <strong>{item.label}</strong>
                <small>{item.hint}</small>
              </span>
            </button>
          {/each}
        </div>
      </details>
    {/if}

    <div class="manage-list">
      {#each filtered as { bot, member, isDisabled, online, status } (bot.user_id)}
        {@const editable = workspace.user?.is_admin || bot.owner_id === workspace.user?.id}
        <article class="manage-card">
          <div class="manage-card-top">
            <div class="member-identity">
              <Avatar user={member ?? bot.user} size={36} {online} />
              <span>
                <strong>
                  {member?.display_name ?? bot.user.display_name}
                  <span class="agent-state" class:online>{isDisabled ? '已停用' : status === 'unknown' ? '状态未知' : online ? '在线' : '离线'}</span>
                </strong>
                <small>@{bot.user.username} · {bot.mode === 'provider' ? (bot.model ?? '未配模型') : (member?.bot?.runtime_meta?.driver ?? bot.driver_hint ?? bot.mode)}</small>
              </span>
            </div>
            <span class="bot-tag">{bot.mode === 'local' ? 'LOCAL DIRECT' : bot.mode === 'bridge' && bot.driver_hint === 'hermes' ? 'HERMES' : bot.mode === 'bridge' ? 'REMOTE BRIDGE' : 'MODEL BOT'}</span>
          </div>

          {#if member?.bot?.runtime_meta?.cwd}
            <p class="muted break-text">工作目录：{member.bot.runtime_meta.cwd}</p>
          {/if}

          {#if editable}
            <div class="row-actions">
              <button type="button" class="button quiet compact" disabled={busy} onclick={() => begin(bot)}>编辑</button>
              <button type="button" class="button quiet compact" disabled={busy} onclick={() => void toggleDisable(bot)}>
                {#if isDisabled}<Play size={13} /> 启用{:else}<Pause size={13} /> 停用{/if}
              </button>
              <button type="button" class="button quiet compact" disabled={busy} onclick={() => void resetSessions(bot)}>
                <RotateCcw size={13} /> 重置会话
              </button>
              {#if bot.mode === 'bridge'}
                <button type="button" class="button quiet compact" disabled={busy} onclick={() => void rotate(bot)}>
                  <KeyRound size={13} /> 轮换 Token
                </button>
              {/if}
              <button type="button" class="icon-button danger-on-hover" disabled={busy} aria-label={'移除 ' + bot.user.display_name} title={'移除 ' + bot.user.display_name}
                onclick={() => void deleteBot(bot)}><Trash2 size={15} /></button>
            </div>
          {/if}
        </article>
      {:else}
        <p class="muted">{busy ? '正在加载…' : focusedId ? '找不到该 Agent' : bots.length ? '没有符合条件的 Agent' : '暂无 Bot。'}</p>
      {/each}
    </div>
  {/if}
</div>

<style>
  summary { cursor: pointer; padding: 6px 0; color: var(--accent-text); }
  .template-grid { margin-top: 6px; }
  .agent-filter { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
  .agent-filter :is(input, select) { min-width: 0; border-radius: 8px; background: var(--field); border: 1px solid var(--stroke); padding: 8px 10px; color: var(--text); }
  .agent-state { margin-left: 5px; color: var(--muted); font-size: 11px; font-weight: 500; }
  .agent-state.online { color: var(--green-text); }
  @media (max-width: 680px) {
    .agent-filter input { font-size: 16px; }
    .manage-card-top { flex-wrap: wrap; }
  }
</style>
