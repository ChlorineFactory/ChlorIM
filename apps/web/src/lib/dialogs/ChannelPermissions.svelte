<script lang="ts">
  import { onMount } from 'svelte'
  import { Check, Lock, Minus, Plus, Shield, Trash2, X } from 'lucide-svelte'
  import type { Channel, ChannelPermission, ChannelPermissionOverwrite, Role } from '@chiorim/shared'
  import {
    deleteChannelPermissionOverwrite, errorText, listChannelPermissions, listRoles, putChannelPermissionOverwrite,
  } from '$lib/api'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace, channel }: { workspace: Workspace; channel: Channel } = $props()

  const PERM_META: Array<{ key: ChannelPermission; label: string; hint: string }> = [
    { key: 'view_channel', label: '查看频道', hint: '控制谁能看到此频道及历史消息' },
    { key: 'send_messages', label: '发送消息', hint: '发言、回复与参与 Thread' },
    { key: 'attach_files', label: '上传附件', hint: '上传图片、文件与音视频' },
    { key: 'add_reactions', label: '添加表情回应', hint: '点击消息 Reaction' },
    { key: 'mention_everyone', label: '提及 @all / @here', hint: '向全员或在线成员发红点提醒' },
    { key: 'manage_messages', label: '管理消息', hint: '置顶或删除他人消息' },
    { key: 'manage_channel', label: '管理频道', hint: '编辑频道设置与权限覆写' },
    { key: 'trigger_bots', label: '触发 AI Bot', hint: '允许在此频道 @Bot 执行任务' },
    { key: 'use_workbench', label: '代码工作台（只读）', hint: '查看代码文件树与 Git Diff' },
    { key: 'git_write', label: 'Git 写操作', hint: 'Stage / Commit / 切换分支 / 丢弃' },
    { key: 'use_terminal', label: '使用频道终端', hint: '打开内嵌 Web PTY 终端' },
  ]

  let roles = $state<Role[]>([])
  let overwrites = $state<ChannelPermissionOverwrite[]>([])
  let selectedKey = $state('role:everyone')
  let addValue = $state('')
  let busy = $state(false)
  let error = $state('')

  const targets = $derived.by(() => {
    const out: Array<{ key: string; type: 'role' | 'user'; id: string; label: string; color?: string | null }> = [
      { key: 'role:everyone', type: 'role', id: 'everyone', label: '@everyone' },
    ]
    const seen = new Set(['role:everyone'])
    for (const ov of overwrites) {
      const k = `${ov.target_type}:${ov.target_id}`
      if (seen.has(k)) continue
      seen.add(k)
      if (ov.target_type === 'role') {
        const r = roles.find(item => item.id === ov.target_id)
        out.push({ key: k, type: 'role', id: ov.target_id, label: r?.name ?? ov.target_id, color: r?.color })
      } else {
        const u = workspace.directory[ov.target_id]
        out.push({ key: k, type: 'user', id: ov.target_id, label: u ? `${u.display_name} (@${u.username})` : ov.target_id })
      }
    }
    return out
  })

  const currentTarget = $derived(targets.find(t => t.key === selectedKey) ?? targets[0])
  const currentOv = $derived(overwrites.find(o => o.target_type === currentTarget.type && o.target_id === currentTarget.id))
  const isPrivatePreset = $derived(
    Boolean(overwrites.find(o => o.target_type === 'role' && o.target_id === 'everyone')?.deny.includes('view_channel')),
  )

  const addableRoles = $derived(roles.filter(r => !r.is_default && !targets.some(t => t.key === `role:${r.id}`)))
  const addableUsers = $derived(workspace.members.filter(m => !targets.some(t => t.key === `user:${m.id}`)))

  async function load() {
    error = ''
    try {
      const [r, ov] = await Promise.all([listRoles(), listChannelPermissions(channel.id)])
      roles = r
      overwrites = ov
    } catch (failure) { error = errorText(failure) }
  }

  onMount(() => { void load() })

  function stateOf(perm: ChannelPermission): 'allow' | 'inherit' | 'deny' {
    if (currentOv?.allow.includes(perm)) return 'allow'
    if (currentOv?.deny.includes(perm)) return 'deny'
    return 'inherit'
  }

  async function setState(perm: ChannelPermission, next: 'allow' | 'inherit' | 'deny') {
    busy = true
    error = ''
    try {
      const allow = (currentOv?.allow ?? []).filter(p => p !== perm)
      const deny = (currentOv?.deny ?? []).filter(p => p !== perm)
      if (next === 'allow') allow.push(perm)
      if (next === 'deny') deny.push(perm)
      overwrites = await putChannelPermissionOverwrite(channel.id, currentTarget.type, currentTarget.id, { allow, deny })
      workspace.toast('已保存', 'success')
    } catch (failure) {
      error = errorText(failure)
      workspace.toast(error, 'error')
    }
    finally { busy = false }
  }

  async function addTarget() {
    if (!addValue) return
    const [type, id] = addValue.split(':') as ['role' | 'user', string]
    busy = true
    error = ''
    try {
      overwrites = await putChannelPermissionOverwrite(channel.id, type, id, { allow: ['view_channel'], deny: [] })
      selectedKey = addValue
      addValue = ''
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }

  async function resetCurrent() {
    if (currentTarget.key === 'role:everyone' && !currentOv) return
    busy = true
    error = ''
    try {
      await deleteChannelPermissionOverwrite(channel.id, currentTarget.type, currentTarget.id)
      overwrites = overwrites.filter(o => !(o.target_type === currentTarget.type && o.target_id === currentTarget.id))
      if (currentTarget.key !== 'role:everyone') selectedKey = 'role:everyone'
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }

  async function togglePrivateChannel() {
    busy = true
    error = ''
    try {
      const ev = overwrites.find(o => o.target_type === 'role' && o.target_id === 'everyone')
      const allow: ChannelPermission[] = (ev?.allow ?? []).filter(p => p !== 'view_channel')
      const deny: ChannelPermission[] = (ev?.deny ?? []).filter(p => p !== 'view_channel')
      if (!isPrivatePreset) deny.push('view_channel')
      overwrites = await putChannelPermissionOverwrite(channel.id, 'role', 'everyone', { allow, deny })
      workspace.toast('已保存', 'success')
    } catch (failure) {
      error = errorText(failure)
      workspace.toast(error, 'error')
    }
    finally { busy = false }
  }

  async function applyAnnouncementPreset() {
    busy = true
    error = ''
    try {
      overwrites = await putChannelPermissionOverwrite(channel.id, 'role', 'everyone', {
        allow: ['view_channel', 'add_reactions'],
        deny: ['send_messages', 'attach_files', 'trigger_bots'],
      })
      workspace.toast('已套用「公告只读频道」权限预设', 'success')
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }
</script>

<div class="settings-stack">
  {#if error}<p class="form-error" role="alert">{error}</p>{/if}

  <div class="manage-card row-between" style="flex-wrap: wrap; gap: 8px;">
    <span class="row-between" style="gap: 6px;">
      <Lock size={14} />
      <strong>私密频道开关</strong>
      <small class="muted">{isPrivatePreset ? '仅明确允许的角色或成员可见' : '当前对 @everyone 可见'}</small>
    </span>
    <div class="row-between" style="gap: 6px;">
      <button type="button" class="button quiet compact" disabled={busy} onclick={() => void applyAnnouncementPreset()}>
        设为公告只读
      </button>
      <button type="button" class="button compact" class:primary={isPrivatePreset} disabled={busy} onclick={() => void togglePrivateChannel()}>
        {isPrivatePreset ? '关闭私密' : '设为私密频道'}
      </button>
    </div>
  </div>

  <div class="roles-grid">
    <aside class="roles-list">
      <div class="row-between" style="gap: 4px; margin-bottom: 6px;">
        <select bind:value={addValue} style="flex: 1; font-size: 12px;" aria-label="添加角色或成员覆写">
          <option value="">+ 添加角色 / 成员…</option>
          {#if addableRoles.length}
            <optgroup label="角色">
              {#each addableRoles as r (r.id)}<option value={`role:${r.id}`}>角色：{r.name}</option>{/each}
            </optgroup>
          {/if}
          {#if addableUsers.length}
            <optgroup label="成员 / Bot">
              {#each addableUsers as u (u.id)}<option value={`user:${u.id}`}>{u.display_name} (@{u.username})</option>{/each}
            </optgroup>
          {/if}
        </select>
        <button type="button" class="icon-button" disabled={busy || !addValue} onclick={() => void addTarget()} title="添加" aria-label="添加">
          <Plus size={14} />
        </button>
      </div>

      {#each targets as t (t.key)}
        <button type="button" class="role-item" class:active={selectedKey === t.key} onclick={() => { selectedKey = t.key }}>
          <span class="role-dot" style={t.color ? `background:${t.color}` : ''}></span>
          <span class="truncate">{t.label}</span>
        </button>
      {/each}
    </aside>

    <div class="roles-editor manage-card">
      <div class="row-between">
        <span class="row-between" style="gap: 6px;">
          <Shield size={14} />
          <strong>{currentTarget.label}</strong>
          <small class="muted">优先顺序：个人 &gt; 角色 &gt; @everyone</small>
        </span>
        {#if currentOv}
          <button type="button" class="button quiet compact danger-on-hover" disabled={busy} onclick={() => void resetCurrent()}>
            <Trash2 size={12} /> 重置继承
          </button>
        {/if}
      </div>

      <div class="perm-list">
        {#each PERM_META as item (item.key)}
          {@const st = stateOf(item.key)}
          <div class="tristate-row">
            <div>
              <strong>{item.label}</strong>
              <small>{item.hint}</small>
            </div>
            <div class="tristate-group" role="group" aria-label={item.label}>
              <button type="button" class:active={st === 'deny'} class="ts-deny" disabled={busy}
                title="显式拒绝" aria-label={`显式拒绝${item.label}`} onclick={() => void setState(item.key, 'deny')}><X size={13} /></button>
              <button type="button" class:active={st === 'inherit'} class="ts-inherit" disabled={busy}
                title="继承默认" aria-label={`继承${item.label}的默认权限`} onclick={() => void setState(item.key, 'inherit')}><Minus size={13} /></button>
              <button type="button" class:active={st === 'allow'} class="ts-allow" disabled={busy}
                title="显式允许" aria-label={`显式允许${item.label}`} onclick={() => void setState(item.key, 'allow')}><Check size={13} /></button>
            </div>
          </div>
        {/each}
      </div>
    </div>
  </div>
</div>
