<script lang="ts">
  import { FolderOpen } from 'lucide-svelte'
  import type { Channel, Workspace } from '@chiorim/shared'
  import { MAX_MEMBERSHIP_IDS } from '@chiorim/shared'
  import { channelsByProject } from '$lib/channel-groups'
  import { shortPath } from '$lib/format'
  import RoomIcon from '$lib/components/RoomIcon.svelte'

  let { folders, rooms, active, ids, change }: {
    folders: Workspace[]; rooms: Channel[]; active: string; ids: string[]; change: (ids: string[]) => void
  } = $props()
  let search = $state('')
  const term = $derived(search.trim().toLowerCase().replace(/^#/, ''))
  const selected = $derived(new Set(ids))
  const current = $derived(rooms.find(room => room.id === active))
  const grouped = $derived(channelsByProject(folders, rooms))
  const visible = $derived.by(() => {
    const groups = folders.map(folder => ({ id: folder.id, name: folder.name, path: folder.work_dir,
      items: grouped.groups.get(folder.id) ?? [] }))
    if (grouped.unassigned.length) groups.push({ id: '', name: '未分组', path: null, items: grouped.unassigned })
    return groups.map(group => ({ ...group, items: group.items.filter(room =>
      [group.name, group.path, room.name, room.work_dir].some(value => value?.toLowerCase().includes(term))),
    })).filter(group => group.items.length)
  })
  const matches = $derived(visible.flatMap(group => group.items))

  function toggle(items: Channel[], add: boolean) {
    const next = new Set(ids)
    for (const room of items) {
      if (add) next.add(room.id)
      else next.delete(room.id)
    }
    change([...next])
  }
</script>

<fieldset class="choice-list grouped-choices">
  <legend>初始加入频道 · 已选 {ids.length} / {rooms.length}</legend>
  {#if ids.length > MAX_MEMBERSHIP_IDS}
    <p class="form-error" role="alert">一次最多加入 {MAX_MEMBERSHIP_IDS} 个频道，请减少选择。</p>
  {:else}
    <p class="muted">{ids.length ? '创建后将加入这些频道，请确认范围。' : '未选频道，创建后可先通过私聊使用。'}</p>
  {/if}
  <input type="search" aria-label="筛选初始频道" placeholder="搜索项目、频道或路径" bind:value={search}
    onkeydown={event => { if (event.key === 'Enter') event.preventDefault() }} />
  <div class="choice-toolbar">
    {#if term}
      <button type="button" class="choice-quick" disabled={!matches.length} onclick={() => toggle(matches, true)}>选中匹配项</button>
      <button type="button" class="choice-quick" disabled={!matches.length} onclick={() => toggle(matches, false)}>取消匹配项</button>
    {:else}
      {#if current}<button type="button" class="choice-quick" onclick={() => change([active])}>仅当前频道</button>{/if}
      <button type="button" class="choice-quick" onclick={() => change(rooms.filter(r => r.type === 'public').map(r => r.id))}>仅公开频道</button>
      <button type="button" class="choice-quick" onclick={() => change(rooms.map(r => r.id))}>全选</button>
      <button type="button" class="choice-quick" onclick={() => change([])}>清空</button>
    {/if}
  </div>
  <div class="choice-scroll">
    {#each visible as group (group.id)}
      {@const count = group.items.filter(room => selected.has(room.id)).length}
      <div class="choice-folder-group">
        <label class="check-row choice-folder-head">
          <input type="checkbox" checked={count === group.items.length} indeterminate={count > 0 && count < group.items.length}
            onchange={event => toggle(group.items, event.currentTarget.checked)} />
          {#if group.path}<FolderOpen size={13} />{/if}
          <strong class="truncate">{group.name}</strong>
          {#if group.path}<code class="choice-path" title={group.path}>{shortPath(group.path)}</code>{/if}
        </label>
        <div class="choice-folder-rooms">
          {#each group.items as room (room.id)}
            <label class="check-row">
              <input type="checkbox" checked={selected.has(room.id)} onchange={event => toggle([room], event.currentTarget.checked)} />
              <RoomIcon type={room.type} size={13} />
              <span class="truncate">{room.name}</span>
              {#if room.type === 'private'}<small>私密</small>{/if}
              {#if active === room.id}<small>当前</small>{/if}
              {#if room.work_dir}<code class="choice-subpath" title={room.work_dir}>{room.work_dir}</code>{/if}
            </label>
          {/each}
        </div>
      </div>
    {:else}<p class="muted" role="status">没有匹配的频道，已选频道保持不变。</p>{/each}
  </div>
</fieldset>

<style>
  fieldset { min-width: 0; }
  p { font-size: 12px; margin: 4px 0 8px; }
  .choice-toolbar { flex-wrap: wrap; margin-top: 5px; }
  .choice-quick { min-height: 28px; }
  .choice-folder-rooms { grid-template-columns: minmax(0, 1fr); }
  .check-row { cursor: pointer; min-width: 0; }
  .check-row small { flex: none; color: var(--accent-text); }
  .check-row code { max-width: 45%; }
</style>
