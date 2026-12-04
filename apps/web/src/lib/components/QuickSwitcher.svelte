<script lang="ts">
  import { tick } from 'svelte'
  import { ArrowRight, Search } from 'lucide-svelte'
  import type { Channel, Member } from '@chiorim/shared'
  import { shortPath } from '$lib/format'
  import { matchesShortcut, shortcuts } from '$lib/shortcuts'
  import type { Workspace } from '$lib/stores/workspace.svelte'
  import Avatar from './Avatar.svelte'
  import Dialog from './Dialog.svelte'
  import RoomIcon from './RoomIcon.svelte'

  let { workspace, close }: { workspace: Workspace; close: () => void } = $props()

  type Entry = { id: string; label: string; hint?: string; room?: Channel; member?: Member; run: () => void }
  let query = $state('')
  let index = $state<number | null>(null)
  let choices = $state<HTMLDivElement>()
  const queryText = $derived(query.trim())
  const folderMap = $derived(new Map(workspace.workspaces.map(folder => [folder.id, folder.name])))
  const dmPeers = $derived(new Set(workspace.channels.flatMap(room => room.dm_peer ? [room.dm_peer.id] : [])))

  function score(value: string, needle: string) {
    const label = value.toLowerCase()
    if (label === needle) return 0
    if (label.startsWith(needle)) return 1
    if (label.includes(needle)) return 2
    let index = 0
    for (const letter of label) if (letter === needle[index]) index++
    return index === needle.length ? 3 : Infinity
  }

  function roomEntry(room: Channel): Entry {
    const peer = room.dm_peer ? workspace.directory[room.dm_peer.id] ?? room.dm_peer : null
    const label = room.type === 'dm' ? peer?.display_name ?? room.name : room.name
    const folder = room.workspace_id ? folderMap.get(room.workspace_id) : undefined
    const hint = room.type === 'dm' ? peer?.username : [folder, room.work_dir && shortPath(room.work_dir)].filter(Boolean).join(' / ')
    return {
      id: room.id, label, hint, room,
      run: () => { workspace.select(room.id); close() },
    }
  }

  const entries = $derived.by((): Entry[] => {
    const rooms = workspace.channels.map(roomEntry)
    const needle = queryText.replace(/^@/, '').toLowerCase()
    if (!queryText) {
      const byId = new Map(rooms.map(entry => [entry.id, entry]))
      const recent = workspace.recentChannelIds.flatMap(id => {
        const entry = byId.get(id)
        return entry ? [entry] : []
      })
      return recent.slice(0, 8)
    }
    const search: Entry = {
      id: 'search', label: `在消息中搜索 “${queryText}”`,
      run: () => { close(); workspace.openSearch('', queryText) },
    }
    const people = workspace.members.filter(member => member.id !== workspace.user?.id && !dmPeers.has(member.id))
      .map((member): Entry => ({
        id: member.id, label: member.display_name, hint: '@' + member.username, member,
        run: () => { close(); void workspace.dm(member.id).catch(error => workspace.report(error)) },
      }))
    const matches = [...rooms, ...people].map(entry => ({
      entry,
      rank: Math.min(...[entry.label, entry.hint, entry.room?.topic, entry.room?.effective_work_dir]
        .filter((value): value is string => Boolean(value)).map(value => score(value, needle))),
    })).filter(match => Number.isFinite(match.rank)).sort((a, b) => a.rank - b.rank)
    return [search, ...matches.slice(0, 14).map(match => match.entry)]
  })

  const activeIndex = $derived(Math.min(index ?? (queryText && entries.length > 1 ? 1 : 0), Math.max(0, entries.length - 1)))

  function keydown(event: KeyboardEvent) {
    if (event.isComposing || !entries.length) return
    if (matchesShortcut(event, shortcuts.selectPrevious) || matchesShortcut(event, shortcuts.selectNext)) {
      event.preventDefault()
      index = (activeIndex + (event.key === shortcuts.selectNext.key ? 1 : -1) + entries.length) % entries.length
      void tick().then(() => choices?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }))
    } else if (matchesShortcut(event, shortcuts.select)) {
      event.preventDefault()
      entries[activeIndex]?.run()
    }
  }
</script>

<Dialog title="快速切换" {close}>
  <label class="search-field">
    <Search size={16} />
    <!-- svelte-ignore a11y_autofocus (The dialog is opened by request to enter a query.) -->
    <input bind:value={query} oninput={() => { index = null }} onkeydown={keydown} autofocus
      role="combobox" aria-label="搜索频道或成员" aria-expanded={Boolean(entries.length)}
      aria-controls="quick-switch-results" aria-activedescendant={entries[activeIndex] ? `quick-switch-${entries[activeIndex].id}` : undefined}
      placeholder="搜索频道或成员" />
  </label>
  {#if !queryText}<h3>最近访问</h3>{/if}
  <div id="quick-switch-results" role="listbox" aria-label="切换结果" bind:this={choices}>
    {#each entries as entry, position (entry.id)}
      <button type="button" role="option" id={`quick-switch-${entry.id}`} tabindex="-1"
        class="search-item" aria-selected={activeIndex === position} onclick={entry.run}>
        {#if entry.room}
          {#if entry.room.dm_peer}<Avatar user={entry.room.dm_peer} size={24} />{:else}<RoomIcon type={entry.room.type} size={16} />{/if}
        {:else if entry.member}
          <Avatar user={entry.member} size={24} online={entry.member.online} />
        {:else}
          <Search size={16} />
        {/if}
        <span class="search-item-main"><strong>{entry.label}</strong>{#if entry.hint}<small>{entry.hint}</small>{/if}</span>
        <ArrowRight size={14} class="muted" />
      </button>
    {:else}
      <p class="muted">暂无最近访问的频道</p>
    {/each}
  </div>
</Dialog>

<style>
  h3 { margin-top: 12px; font-size: 11.5px; color: var(--muted); }
  [role="listbox"] { margin-top: 5px; max-height: 48dvh; overflow: auto; }
  [aria-selected="true"] { background: var(--active); }
  .search-item { min-height: 35px; }
</style>
