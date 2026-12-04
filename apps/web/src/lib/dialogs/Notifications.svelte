<script lang="ts">
  import { onMount } from 'svelte'
  import { Bell, BellOff, BellRing, Smartphone, Trash2, Volume2 } from 'lucide-svelte'
  import { profilePatchSchema, userSchema } from '@chiorim/shared'
  import type { PushSubscriptionInfo } from '@chiorim/shared'
  import { api, deletePushSubscription, errorText, getPushVapidKey, listPushSubscriptions, subscribePush } from '$lib/api'
  import { formatStamp } from '$lib/format'
  import SettingsSection from '$lib/components/settings/SettingsSection.svelte'
  import SettingRow from '$lib/components/settings/SettingRow.svelte'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace }: { workspace: Workspace } = $props()
  const supported = typeof Notification !== 'undefined'
  const pushSupported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window
  let permission = $state<NotificationPermission>(supported ? Notification.permission : 'denied')
  let pushSubs = $state<PushSubscriptionInfo[]>([])
  let pushBusy = $state(false)
  let pushError = $state('')
  let dndBusy = $state(false)

  const dndActive = $derived(Boolean(workspace.user?.dnd_until && workspace.user.dnd_until > Date.now()))

  async function setDnd(until: number | null) {
    dndBusy = true
    try {
      const updated = await api('/users/me', userSchema, 'PATCH', profilePatchSchema.parse({ dnd_until: until }))
      workspace.user = updated
      if (workspace.directory[updated.id]) workspace.directory[updated.id] = { ...workspace.directory[updated.id], ...updated }
      workspace.toast('已保存', 'success')
    } catch (e) { workspace.report(e) }
    finally { dndBusy = false }
  }

  function urlBase64ToUint8Array(base64String: string) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
    const raw = atob(base64)
    return Uint8Array.from([...raw].map(c => c.charCodeAt(0)))
  }

  async function loadPushSubs() {
    try { pushSubs = await listPushSubscriptions() } catch { /* ignore */ }
  }

  onMount(() => { void loadPushSubs() })

  async function enableWebPush() {
    if (!pushSupported) return
    pushBusy = true
    pushError = ''
    try {
      if (supported && Notification.permission !== 'granted') {
        permission = await Notification.requestPermission()
        if (permission !== 'granted') throw new Error('浏览器未授予通知权限')
      }
      const { public_key } = await getPushVapidKey()
      const reg = await navigator.serviceWorker.register('/sw.js')
      await navigator.serviceWorker.ready
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(public_key),
      })
      const json = sub.toJSON()
      if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) throw new Error('浏览器未返回完整推送凭据')
      await subscribePush({ endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } })
      await loadPushSubs()
      workspace.toast('当前设备已开启 PWA 后台离线推送', 'success')
    } catch (failure) {
      pushError = errorText(failure)
    } finally { pushBusy = false }
  }

  async function removePushSub(id: string) {
    pushBusy = true
    pushError = ''
    try {
      await deletePushSubscription(id)
      pushSubs = pushSubs.filter(s => s.id !== id)
    } catch (failure) { pushError = errorText(failure) }
    finally { pushBusy = false }
  }

  let desktopBusy = $state(false)

  async function toggleDesktop(control: HTMLInputElement) {
    const checked = control.checked
    desktopBusy = true
    try {
      if (checked && permission !== 'granted') {
        permission = await Notification.requestPermission()
        if (permission !== 'granted') throw new Error('浏览器未授予桌面通知权限')
      }
      workspace.setNotifyPrefs(checked, workspace.soundNotify)
      workspace.toast('已保存', 'success')
    } catch (failure) {
      control.checked = workspace.desktopNotify
      workspace.report(failure)
    } finally {
      desktopBusy = false
    }
  }

  function toggleSound(control: HTMLInputElement) {
    try {
      workspace.setNotifyPrefs(workspace.desktopNotify, control.checked)
      workspace.toast('已保存', 'success')
    } catch (failure) {
      control.checked = workspace.soundNotify
      workspace.report(failure)
    }
  }
</script>

<div class="settings-stack">
  <SettingsSection title="全局免打扰（DND）">
    {#snippet description()}
      {#if dndActive && workspace.user?.dnd_until}
        当前免打扰中，至 <strong>{formatStamp(workspace.user.dnd_until)}</strong> 自动恢复（紧急审批卡片除外）。
      {:else}
        开启后将暂停提示音、桌面通知与非紧急 Web Push 推送。
      {/if}
    {/snippet}
    {#snippet actions()}
      {#if dndActive}
        <button type="button" class="button quiet compact" disabled={dndBusy} onclick={() => void setDnd(null)}>
          <BellOff size={13} /> 立即恢复
        </button>
      {/if}
    {/snippet}
    <div class="dnd-presets">
      <button type="button" class="button quiet compact" disabled={dndBusy} onclick={() => void setDnd(Date.now() + 30 * 60_000)}>30 分钟</button>
      <button type="button" class="button quiet compact" disabled={dndBusy} onclick={() => void setDnd(Date.now() + 60 * 60_000)}>1 小时</button>
      <button type="button" class="button quiet compact" disabled={dndBusy} onclick={() => void setDnd(Date.now() + 4 * 3600_000)}>4 小时</button>
      <button type="button" class="button quiet compact" disabled={dndBusy} onclick={() => {
        const t = new Date(); t.setDate(t.getDate() + 1); t.setHours(9, 0, 0, 0); void setDnd(t.getTime())
      }}>直到明早 09:00</button>
    </div>
  </SettingsSection>

  <SettingsSection title="消息提醒" description="当标签页处于后台时，对未静音频道的新消息发出提醒">
    <div class="pref-list">
      <SettingRow label="浏览器桌面通知"
        hint={!supported ? '当前浏览器不支持桌面通知' : permission === 'denied' ? '已在浏览器设置中拒绝通知权限' : '切到其他标签页时弹出系统通知'}>
        {#snippet icon()}<Bell size={16} />{/snippet}
        <input type="checkbox" checked={workspace.desktopNotify} disabled={!supported || permission === 'denied' || desktopBusy}
          onchange={(event) => void toggleDesktop(event.currentTarget)} />
      </SettingRow>
      <SettingRow label="轻柔提示音" hint="收到未静音频道的新消息时播放轻提示音">
        {#snippet icon()}<Volume2 size={16} />{/snippet}
        <input type="checkbox" checked={workspace.soundNotify} onchange={(event) => toggleSound(event.currentTarget)} />
      </SettingRow>
    </div>
  </SettingsSection>

  <SettingsSection title="手机与后台推送" description="关闭浏览器标签后仍能收到 @提及 和私信提醒">
    {#snippet actions()}
      <button type="button" class="button primary compact" disabled={!pushSupported || pushBusy} onclick={() => void enableWebPush()}>
        <BellRing size={13} /> {pushBusy ? '订阅中…' : '订阅本设备'}
      </button>
    {/snippet}
    <p class="muted">还可接收长任务完成和审批卡片通知</p>
    {#if !pushSupported}<p class="muted">当前浏览器不支持 Service Worker Web Push（需 HTTPS 或 localhost）。</p>{/if}
    {#if pushError}<p class="form-error" role="alert">{pushError}</p>{/if}
    {#if pushSubs.length}
      <div class="manage-list">
        {#each pushSubs as sub (sub.id)}
          <div class="manage-card row-between">
            <span class="row-between" style="gap: 8px;">
              <Smartphone size={14} />
              <span>
                <strong>{sub.user_agent.slice(0, 48) || '已订阅设备'}</strong>
                <small class="muted" style="display: block;">{formatStamp(sub.created_at)}</small>
              </span>
            </span>
            <button type="button" class="icon-button danger-on-hover" disabled={pushBusy} onclick={() => void removePushSub(sub.id)} title="移除推送设备" aria-label="移除推送设备">
              <Trash2 size={14} />
            </button>
          </div>
        {/each}
      </div>
    {/if}
  </SettingsSection>
</div>
