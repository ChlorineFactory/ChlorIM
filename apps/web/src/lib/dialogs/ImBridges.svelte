<script lang="ts">
  import { onMount } from 'svelte'
  import { Copy, Pause, Play, Plus, Send, Share2, Trash2 } from 'lucide-svelte'
  import type { ImBridge, ImPlatform } from '@chiorim/shared'
  import { copyText, createImBridge, deleteImBridge, errorText, listImBridges, testImBridge, updateImBridge } from '$lib/api'
  import SaveBar from '$lib/components/settings/SaveBar.svelte'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace }: { workspace: Workspace } = $props()

  let items = $state<ImBridge[]>([])
  let loading = $state(false)
  let busy = $state(false)
  let error = $state('')
  let creating = $state(false)

  let platform = $state<ImPlatform>('telegram')
  let name = $state('')
  let channelId = $state('')
  let botToken = $state('')
  let chatId = $state('')
  let webhookUrl = $state('')
  let verifyToken = $state('')

  const channels = $derived(workspace.channels.filter(c => c.type !== 'dm'))

  let form = $state<HTMLFormElement>()
  let original = $state('')
  const dirty = $derived(formValues() !== original)

  function formValues() {
    return JSON.stringify([platform, name, channelId, botToken, chatId, webhookUrl, verifyToken])
  }

  function closeEditor() {
    creating = false
    error = ''
    platform = 'telegram'
    name = ''
    channelId = channels.find(channel => channel.id === workspace.activeId)?.id ?? channels[0]?.id ?? ''
    botToken = ''
    chatId = ''
    webhookUrl = ''
    verifyToken = ''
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
    try { items = await listImBridges() }
    catch (failure) { error = errorText(failure) }
    finally { loading = false }
  }

  onMount(() => {
    channelId = workspace.active?.type !== 'dm' ? (workspace.active?.id ?? channels[0]?.id ?? '') : (channels[0]?.id ?? '')
    void load()
  })

  async function submit(event: SubmitEvent) {
    event.preventDefault()
    if (!name.trim() || !channelId) return
    busy = true
    error = ''
    try {
      const created = await createImBridge({
        platform,
        name: name.trim(),
        channel_id: channelId,
        enabled: true,
        config: {
          ...(platform === 'telegram' ? { bot_token: botToken.trim(), chat_id: chatId.trim() } : { webhook_url: webhookUrl.trim() }),
          ...(verifyToken.trim() ? { verify_token: verifyToken.trim() } : {}),
        },
      })
      items = [created, ...items]
      name = ''
      botToken = ''
      chatId = ''
      webhookUrl = ''
      verifyToken = ''
      creating = false
      workspace.toast('外部 IM 桥接已创建', 'success')
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }

  async function toggle(item: ImBridge) {
    busy = true
    error = ''
    try {
      const updated = await updateImBridge(item.id, { enabled: !item.enabled })
      items = items.map(b => b.id === item.id ? updated : b)
      workspace.toast('已保存', 'success')
    } catch (failure) { error = errorText(failure); workspace.toast(error, 'error') }
    finally { busy = false }
  }

  async function sendTest(item: ImBridge) {
    busy = true
    error = ''
    try {
      await testImBridge(item.id)
      workspace.toast(`已向「${item.name}」发送测试通知`, 'success')
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }

  async function removeItem(item: ImBridge) {
    const ok = await workspace.confirm({
      title: `删除外部桥接「${item.name}」`,
      description: '删除后将停止该频道与外部 IM 之间的双向消息同步。',
      confirmLabel: '删除',
      danger: true,
    })
    if (!ok) return
    busy = true
    try {
      await deleteImBridge(item.id)
      items = items.filter(b => b.id !== item.id)
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }

  async function copyCallback(path: string) {
    const full = `${window.location.origin}${path}`
    await copyText(full)
    workspace.toast('入站回调 URL 已复制', 'success')
  }
</script>

<div class="settings-stack">
  <div class="row-between">
    <p class="muted">将 ChlorIM 频道与 Telegram Bot、飞书群机器人或 Discord Webhook 双向打通，出站推送消息与审批卡片，入站回复直接驱动 Agent。</p>
    <button type="button" class="button primary" disabled={busy} onclick={() => void toggleEditor()}>
      <Plus size={14} /> {creating ? '收起表单' : '新建桥接'}
    </button>
  </div>

  {#if error}<p class="form-error" role="alert">{error}</p>{/if}

  {#if creating}
    <form bind:this={form} class="stack-form manage-card" onsubmit={submit}>
      <div class="form-row two">
        <label>桥接名称<input bind:value={name} required maxlength={100} placeholder="例如：Telegram 随身通知 / 飞书告警群" /></label>
        <label>外部平台
          <select bind:value={platform}>
            <option value="telegram">Telegram Bot（长轮询 + 回调双向）</option>
            <option value="feishu">飞书 / Lark 群机器人</option>
            <option value="discord">Discord Webhook</option>
          </select>
        </label>
      </div>

      <label>绑定 ChlorIM 频道
        <select bind:value={channelId}>
          {#each channels as ch (ch.id)}<option value={ch.id}>#{ch.name}</option>{/each}
        </select>
      </label>

      {#if platform === 'telegram'}
        <div class="form-row two">
          <label>Telegram Bot Token<input type="password" bind:value={botToken} required placeholder="123456:ABC-DEF..." /></label>
          <label>目标 Chat ID<input bind:value={chatId} required placeholder="例如：-1001234567890" /></label>
        </div>
      {:else}
        <label>出站 Webhook URL<input type="url" bind:value={webhookUrl} required placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..." /></label>
      {/if}

      <label>入站校验 Token（留空关闭 HTTP 入站回调）
        <input type="password" autocomplete="new-password" bind:value={verifyToken} maxlength={256} placeholder="请设置独立的随机 Token，不影响出站转发和 Telegram 轮询" />
      </label>

      <SaveBar {workspace} {dirty} {busy} onSave={() => form?.requestSubmit()} onReset={closeEditor} />
    </form>
  {/if}

  {#if loading && !items.length}
    <div class="feed-status"><span class="spinner"></span> 读取桥接列表…</div>
  {:else}
    <div class="manage-list">
      {#each items as item (item.id)}
        <article class="manage-card">
          <div class="manage-card-top">
            <div class="row-between" style="gap: 8px;">
              <Share2 size={14} />
              <strong>{item.name}</strong>
              <span class="wb-scope-tag">{item.platform.toUpperCase()}</span>
              <span class="wb-scope-tag" class:active={item.enabled}>{item.enabled ? '已启用' : '已暂停'}</span>
            </div>
            <div class="row-between" style="gap: 4px;">
              <button type="button" class="button quiet compact" disabled={busy} onclick={() => void sendTest(item)} title="发送测试消息">
                <Send size={12} /> 测试
              </button>
              <button type="button" class="icon-button" disabled={busy} onclick={() => void toggle(item)} title={item.enabled ? '暂停' : '启用'} aria-label={item.enabled ? '暂停' : '启用'}>
                {#if item.enabled}<Pause size={14} />{:else}<Play size={14} />{/if}
              </button>
              <button type="button" class="icon-button danger-on-hover" disabled={busy} onclick={() => void removeItem(item)} title="删除桥接" aria-label="删除桥接">
                <Trash2 size={14} />
              </button>
            </div>
          </div>
          <p class="muted" style="margin: 4px 0;">#{item.channel_name} · {item.config_summary}</p>
          {#if item.callback_path}
            <div class="row-between" style="gap: 6px; margin-top: 4px;">
              <code class="truncate" style="font-size: 11.5px;">POST {item.callback_path}</code>
              <button type="button" class="button quiet compact" onclick={() => void copyCallback(item.callback_path!)}>
                <Copy size={11} /> 复制回调 URL
              </button>
            </div>
          {/if}
        </article>
      {:else}
        <p class="muted">暂无外部 IM 桥接。绑定后可在 Telegram / 飞书 / Discord 实时收发 ChlorIM 消息。</p>
      {/each}
    </div>
  {/if}
</div>
