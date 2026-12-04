<script lang="ts">
  import { onMount } from 'svelte'
  import { Plus, Shield, Trash2, Users } from 'lucide-svelte'
  import type { ChannelPermission, Role } from '@chiorim/shared'
  import { createRole, deleteRole, errorText, listRoles, setUserRoles, updateRole } from '$lib/api'
  import Avatar from '$lib/components/Avatar.svelte'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace }: { workspace: Workspace } = $props()

  const PERM_LABELS: Array<{ key: ChannelPermission; label: string; hint: string }> = [
    { key: 'view_channel', label: '查看频道', hint: '默认可见公开频道与历史记录' },
    { key: 'send_messages', label: '发送消息', hint: '允许发言与回复 Thread' },
    { key: 'attach_files', label: '上传附件', hint: '允许发送图片、文件与音视频' },
    { key: 'add_reactions', label: '表情回应', hint: '允许添加表情回应' },
    { key: 'mention_everyone', label: '提及 @all / @here', hint: '允许向全体或在线成员发送提醒' },
    { key: 'manage_messages', label: '管理消息', hint: '允许置顶或删除他人消息' },
    { key: 'manage_channel', label: '管理频道', hint: '允许编辑频道设置与权限覆写' },
    { key: 'trigger_bots', label: '触发 AI Bot', hint: '允许 @Bot / Agent 执行任务' },
    { key: 'use_workbench', label: '代码工作台（只读）', hint: '允许查看频道文件树与 Git Diff' },
    { key: 'git_write', label: 'Git 写操作', hint: '允许 Stage / Commit / 切分支 / 丢弃' },
    { key: 'use_terminal', label: '使用频道终端', hint: '允许打开频道 Web PTY 终端' },
  ]
  const SWATCHES = ['#3dd6b5', '#58a6ff', '#a371f7', '#f778ba', '#f0883e', '#d29922', '#3fb950', '#f85149']

  let roles = $state<Role[]>([])
  let activeId = $state('everyone')
  let tab = $state<'perms' | 'members'>('perms')
  let busy = $state(false)
  let error = $state('')
  let newName = $state('')
  let newColor = $state('#3dd6b5')

  let editName = $state('')
  let editColor = $state('')
  let editPerms = $state<ChannelPermission[]>([])

  const selected = $derived(roles.find(r => r.id === activeId) ?? roles[0] ?? null)
  const humans = $derived(workspace.members.filter(m => m.kind === 'human'))

  function syncDraft(role: Role | null) {
    if (!role) return
    editName = role.name
    editColor = role.color ?? ''
    editPerms = [...role.permissions]
  }

  async function load() {
    try {
      roles = await listRoles()
      workspace.roles = roles
      syncDraft(roles.find(r => r.id === activeId) ?? roles[0] ?? null)
    } catch (failure) { error = errorText(failure) }
  }

  onMount(() => { void load() })

  function selectRole(role: Role) {
    activeId = role.id
    syncDraft(role)
    if (role.is_default) tab = 'perms'
  }

  function togglePerm(perm: ChannelPermission) {
    editPerms = editPerms.includes(perm) ? editPerms.filter(p => p !== perm) : [...editPerms, perm]
  }

  async function saveRole() {
    if (!selected) return
    busy = true
    error = ''
    try {
      const updated = await updateRole(selected.id, {
        ...(selected.is_default ? {} : { name: editName.trim() || selected.name }),
        color: editColor.trim() || null,
        permissions: editPerms,
      })
      roles = roles.map(r => r.id === updated.id ? { ...updated, member_count: r.member_count } : r)
      workspace.roles = roles
      workspace.toast('角色权限已保存', 'success')
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }

  async function addRole(event: SubmitEvent) {
    event.preventDefault()
    if (!newName.trim()) return
    busy = true
    error = ''
    try {
      const created = await createRole({
        name: newName.trim(),
        color: newColor || null,
        position: roles.length * 10,
        permissions: ['view_channel', 'send_messages', 'attach_files', 'add_reactions', 'trigger_bots', 'use_workbench'],
      })
      roles = [created, ...roles]
      workspace.roles = roles
      newName = ''
      selectRole(created)
      workspace.toast(`角色「${created.name}」已创建`, 'success')
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }

  async function removeRole(role: Role) {
    const ok = await workspace.confirm({
      title: `删除角色「${role.name}」`,
      description: '删除后该角色的所有成员分配与频道权限覆写都将一并移除。',
      confirmLabel: '删除',
      danger: true,
    })
    if (!ok) return
    busy = true
    try {
      await deleteRole(role.id)
      roles = roles.filter(r => r.id !== role.id)
      workspace.roles = roles
      selectRole(roles[0] ?? null)
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }

  async function toggleMemberRole(userId: string, hasIt: boolean) {
    if (!selected || selected.is_default) return
    const member = workspace.directory[userId]
    const currentIds = (member?.roles ?? []).map(r => r.id)
    const nextIds = hasIt ? currentIds.filter(id => id !== selected.id) : [...new Set([...currentIds, selected.id])]
    busy = true
    error = ''
    try {
      await setUserRoles(userId, nextIds)
      await workspace.syncLists()
      await load()
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }
</script>

<div class="settings-section-stack">
  <p class="muted">类似 Discord 的角色与权限体系：先定义角色全局默认权限，再在各「频道设置 → 权限」中按角色或成员进行三态覆写（允许 / 继承 / 拒绝）。</p>
  {#if error}<p class="form-error" role="alert">{error}</p>{/if}

  <form class="row-between manage-card" style="gap: 8px;" onsubmit={addRole}>
    <input bind:value={newName} maxlength={60} placeholder="新建角色名，如：核心开发 / 测试 / 访客" style="flex: 1;" />
    <input type="color" bind:value={newColor} title="角色颜色" style="width: 38px; height: 32px; padding: 2px;" />
    <button type="submit" class="button primary compact" disabled={busy || !newName.trim()}><Plus size={13} /> 创建角色</button>
  </form>

  <div class="roles-grid">
    <aside class="roles-list">
      {#each roles as role (role.id)}
        <button type="button" class="role-item" class:active={selected?.id === role.id} onclick={() => selectRole(role)}>
          <span class="role-dot" style={role.color ? `background:${role.color}` : ''}></span>
          <span class="truncate">{role.name}</span>
          {#if !role.is_default}<small>{role.member_count}</small>{/if}
        </button>
      {/each}
    </aside>

    {#if selected}
      <div class="roles-editor manage-card">
        <div class="row-between">
          <div class="row-between" style="gap: 6px;">
            <Shield size={15} />
            <strong>{selected.name}</strong>
          </div>
          <div class="row-between" style="gap: 6px;">
            {#if !selected.is_default}
              <button type="button" class="button quiet compact" class:primary={tab === 'perms'} onclick={() => { tab = 'perms' }}>权限</button>
              <button type="button" class="button quiet compact" class:primary={tab === 'members'} onclick={() => { tab = 'members' }}>
                <Users size={12} /> 成员 ({selected.member_count})
              </button>
              <button type="button" class="icon-button danger-on-hover" disabled={busy} onclick={() => void removeRole(selected)} title="删除角色">
                <Trash2 size={14} />
              </button>
            {/if}
          </div>
        </div>

        {#if tab === 'perms'}
          {#if !selected.is_default}
            <div class="form-row two">
              <label>角色名称<input bind:value={editName} maxlength={60} /></label>
              <label>角色颜色
                <div class="row-between" style="gap: 4px;">
                  {#each SWATCHES as c}
                    <button type="button" class="swatch-btn" class:picked={editColor === c} style={`background:${c}`}
                      aria-label={c} onclick={() => { editColor = c }}></button>
                  {/each}
                  <button type="button" class="button quiet compact" onclick={() => { editColor = '' }}>默认</button>
                </div>
              </label>
            </div>
          {/if}

          <div class="perm-list">
            {#each PERM_LABELS as item (item.key)}
              <label class="toggle-row">
                <span class="toggle-label">
                  <span><strong>{item.label}</strong><small>{item.hint}</small></span>
                </span>
                <input type="checkbox" checked={editPerms.includes(item.key)} onchange={() => togglePerm(item.key)} />
              </label>
            {/each}
          </div>

          <div class="dialog-actions">
            <button type="button" class="button primary" disabled={busy} onclick={() => void saveRole()}>保存角色权限</button>
          </div>
        {:else}
          <div class="manage-list">
            {#each humans as person (person.id)}
              {@const hasIt = (person.roles ?? []).some(r => r.id === selected.id)}
              <label class="toggle-row">
                <span class="toggle-label">
                  <Avatar user={person} size={26} online={person.online} />
                  <span><strong>{person.display_name}</strong><small>@{person.username}</small></span>
                </span>
                <input type="checkbox" checked={hasIt} disabled={busy} onchange={() => void toggleMemberRole(person.id, hasIt)} />
              </label>
            {/each}
          </div>
        {/if}
      </div>
    {/if}
  </div>
</div>
