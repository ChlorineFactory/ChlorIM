<script lang="ts">
  import type { Workspace } from '$lib/stores/workspace.svelte'
  import SettingsSection from '$lib/components/settings/SettingsSection.svelte'
  import Roles from './Roles.svelte'
  import ChannelPermissions from './ChannelPermissions.svelte'
  import PolicyMatrix from './PolicyMatrix.svelte'

  let { workspace }: { workspace: Workspace } = $props()
  const tabs = [
    { id: 'roles', label: '角色' },
    { id: 'overrides', label: '频道覆盖' },
    { id: 'policies', label: '命令策略' },
  ] as const
  type Tab = typeof tabs[number]['id']

  let tab = $state<Tab>('roles')
  let channelId = $state('')
  const channels = $derived(workspace.channels.filter(channel => channel.type !== 'dm'))
  const channel = $derived(channels.find(item => item.id === channelId)
    ?? channels.find(item => item.id === workspace.activeId)
    ?? channels[0])

  $effect(() => {
    const intent = workspace.settings.intent
    if (!intent) return
    if (intent.subTab === 'overrides') {
      tab = 'overrides'
      channelId = intent.channelId ?? ''
    }
    workspace.settings.intent = null
  })

  async function pick(next: Tab) {
    if (next !== tab && await workspace.settings.canLeave()) tab = next
  }
</script>

<div class="settings-stack">
  <div class="sub-tabs" role="group" aria-label="权限设置">
    {#each tabs as item (item.id)}
      <button type="button" class:active={tab === item.id} aria-pressed={tab === item.id}
        onclick={() => void pick(item.id)}>{item.label}</button>
    {/each}
  </div>

  {#if tab === 'roles'}
    <Roles {workspace} />
  {:else if tab === 'overrides'}
    <SettingsSection title="频道权限覆盖" description="为选定频道配置角色和成员权限">
      {#if channel}
        <div class="form-row">
          <select aria-label="选择频道" value={channel.id} onchange={(event) => { channelId = event.currentTarget.value }}>
            {#each channels as item (item.id)}
              <option value={item.id}>#{item.name}</option>
            {/each}
          </select>
        </div>
      {:else}
        <p class="muted">暂无可管理的频道</p>
      {/if}
    </SettingsSection>
    {#if channel}
      {#key channel.id}<ChannelPermissions {workspace} {channel} />{/key}
    {/if}
  {:else}
    <PolicyMatrix {workspace} />
  {/if}
</div>
