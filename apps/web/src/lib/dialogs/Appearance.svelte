<script lang="ts">
  import { onMount } from 'svelte'
  import { Bell, BellOff, BellRing, Moon, Smartphone, Sun, Trash2, Volume2 } from 'lucide-svelte'
  import { profilePatchSchema, userSchema } from '@chiorim/shared'
  import type { PushSubscriptionInfo } from '@chiorim/shared'
  import { api, deletePushSubscription, errorText, getPushVapidKey, listPushSubscriptions, subscribePush } from '$lib/api'
  import { formatStamp } from '$lib/format'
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
      workspace.toast(until ? `已开启全局免打扰至 ${formatStamp(until)}` : '已关闭全局免打扰', 'success')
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

  async function toggleDesktop(checked: boolean) {
    if (!supported) return
    if (checked && permission !== 'granted') {
      permission = await Notification.requestPermission()
      if (permission !== 'granted') {
        workspace.setNotifyPrefs(false, workspace.soundNotify)
        workspace.toast('浏览器未授予桌面通知权限', 'error')
        return
      }
    }
    workspace.setNotifyPrefs(checked, workspace.soundNotify)
    workspace.toast(checked ? '已开启桌面消息提醒' : '已关闭桌面消息提醒', 'info')
  }

  function toggleSound(checked: boolean) {
    workspace.setNotifyPrefs(workspace.desktopNotify, checked)
  }
</script>

<div class="settings-section-stack">
  <section class="settings-card">
    <div class="settings-card-head">
      <h3>界面主题</h3>
      <p class="muted">即时切换，自动保存在当前浏览器。</p>
    </div>
    <div class="theme-cards">
      <button type="button" class="theme-card" class:active={workspace.theme === 'dark'}
        onclick={() => workspace.setTheme('dark')}>
        <Moon size={16} />
        <strong>深色</strong>
      </button>
      <button type="button" class="theme-card" class:active={workspace.theme === 'light'}
        onclick={() => workspace.setTheme('light')}>
        <Sun size={16} />
        <strong>浅色</strong>
      </button>
    </div>
  </section>

  <section class="settings-card">
    <div class="settings-card-head">
      <h3>聊天消息布局</h3>
      <p class="muted">切换专业频道流（Discord / Slack）或亲切左右气泡（微信 / Telegram）视图。</p>
    </div>
    <div class="theme-cards">
      <button type="button" class="theme-card" class:active={workspace.chatLayout === 'stream'}
        onclick={() => workspace.setChatLayout('stream')}>
        <strong>频道流（左对齐）</strong>
      </button>
      <button type="button" class="theme-card" class:active={workspace.chatLayout === 'bubble'}
        onclick={() => workspace.setChatLayout('bubble')}>
        <strong>左右气泡（IM 风格）</strong>
      </button>
    </div>
  </section>

  <section class="settings-card">
    <div class="settings-card-head row-between">
      <div>
        <h3>全局免打扰（DND）</h3>
        <p class="muted">
          {#if dndActive && workspace.user?.dnd_until}
            当前免打扰中，至 <strong>{formatStamp(workspace.user.dnd_until)}</strong> 自动恢复（紧急审批卡片除外）。
          {:else}
            开启后将暂停提示音、桌面通知与非紧急 Web Push 推送。
          {/if}
        </p>
      </div>
      {#if dndActive}
        <button type="button" class="button quiet compact" disabled={dndBusy} onclick={() => void setDnd(null)}>
          <BellOff size={13} /> 立即恢复
        </button>
      {/if}
    </div>
    <div class="dnd-presets">
      <button type="button" class="button quiet compact" disabled={dndBusy} onclick={() => void setDnd(Date.now() + 30 * 60_000)}>30 分钟</button>
      <button type="button" class="button quiet compact" disabled={dndBusy} onclick={() => void setDnd(Date.now() + 60 * 60_000)}>1 小时</button>
      <button type="button" class="button quiet compact" disabled={dndBusy} onclick={() => void setDnd(Date.now() + 4 * 3600_000)}>4 小时</button>
      <button type="button" class="button quiet compact" disabled={dndBusy} onclick={() => {
        const t = new Date(); t.setDate(t.getDate() + 1); t.setHours(9, 0, 0, 0); void setDnd(t.getTime())
      }}>直到明早 09:00</button>
    </div>
  </section>

  <section class="settings-card">
    <div class="settings-card-head">
      <h3>消息提醒</h3>
      <p class="muted">当标签页处于后台时，对未静音频道的新消息发出提醒。</p>
    </div>
    <div class="pref-list">
      <label class="toggle-row">
        <span class="toggle-label">
          <Bell size={16} />
          <span>
            <strong>浏览器桌面通知</strong>
            <small>{!supported ? '当前浏览器不支持桌面通知' : permission === 'denied' ? '已在浏览器设置中拒绝通知权限' : '切到其他标签页时弹出系统通知'}</small>
          </span>
        </span>
        <input type="checkbox" checked={workspace.desktopNotify} disabled={!supported || permission === 'denied'}
          onchange={(e) => void toggleDesktop(e.currentTarget.checked)} />
      </label>

      <label class="toggle-row">
        <span class="toggle-label">
          <Volume2 size={16} />
          <span>
            <strong>轻柔提示音</strong>
            <small>收到未静音频道的新消息时播放轻提示音</small>
          </span>
        </span>
        <input type="checkbox" checked={workspace.soundNotify} onchange={(e) => toggleSound(e.currentTarget.checked)} />
      </label>
    </div>
  </section>

  <section class="settings-card">
    <div class="settings-card-head row-between">
      <div>
        <h3>PWA 后台离线推送（Web Push）</h3>
        <p class="muted">关闭页面或锁屏后，收到 @提及、长任务完成或审批卡片时直达手机/桌面通知。</p>
      </div>
      <button type="button" class="button primary compact" disabled={!pushSupported || pushBusy} onclick={() => void enableWebPush()}>
        <BellRing size={13} /> {pushBusy ? '订阅中…' : '订阅本设备'}
      </button>
    </div>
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
            <button type="button" class="icon-button danger-on-hover" disabled={pushBusy} onclick={() => void removePushSub(sub.id)} title="移除推送设备">
              <Trash2 size={14} />
            </button>
          </div>
        {/each}
      </div>
    {/if}
  </section>
</div>
