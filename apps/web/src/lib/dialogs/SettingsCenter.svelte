<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { ArrowLeft, LogOut, Search, X } from 'lucide-svelte'
  import type { Workspace } from '$lib/stores/workspace.svelte'
  import { loadSettingsPanel } from '$lib/lazy'
  import ToastStack from '$lib/components/ToastStack.svelte'
  import { SETTINGS, SETTINGS_GROUPS } from '$lib/settings-registry'
  import { isEditingTarget, matchesShortcut, shortcuts } from '$lib/shortcuts'
  import type { SettingsTab } from '$lib/settings-registry'

  let { workspace }: { workspace: Workspace } = $props()
  let dialog: HTMLDialogElement
  let searchInput: HTMLInputElement
  let pageClose: HTMLButtonElement
  let navClose: HTMLButtonElement
  let compact = $state(false)
  let leaving = $state(false)
  let query = $state('')
  let currentResult = $state(0)
  let lazyRetry = $state(0)

  const active = $derived(workspace.settingsTab ?? 'profile')
  const isAdmin = $derived(workspace.user?.is_admin ?? false)
  const visible = $derived(SETTINGS.filter(item => isAdmin || !item.adminOnly))
  const entry = $derived(visible.find(item => item.id === active) ?? visible[0])
  const showContent = $derived(!compact || workspace.settingsShowContent)
  const normalizedQuery = $derived(query.trim().toLowerCase())
  const groups = $derived(SETTINGS_GROUPS.filter(group => isAdmin || !group.adminOnly).map(group => ({
    ...group,
    items: visible.filter(item => item.group === group.id &&
      [item.label, item.description, ...item.keywords].some(value => value.toLowerCase().includes(normalizedQuery))),
  })).filter(group => group.items.length))
  const results = $derived(groups.flatMap(group => group.items))

  onMount(() => {
    const media = window.matchMedia('(max-width: 720px)')
    const onResize = () => { compact = media.matches }
    onResize()
    media.addEventListener('change', onResize)
    void tick().then(() => {
      if (!dialog.isConnected) return
      dialog.showModal()
      if (showContent) pageClose.focus()
      else navClose.focus()
    })
    return () => {
      media.removeEventListener('change', onResize)
      dialog.close()
    }
  })

  $effect(() => {
    if (entry.id !== active) void workspace.openSettings('profile')
  })

  async function pick(tab: SettingsTab) {
    if (await workspace.openSettings(tab) && compact) {
      query = ''
      currentResult = 0
      await tick()
      pageClose.focus()
    }
  }

  async function back() {
    if (!await workspace.canLeaveSettings()) return
    workspace.settingsShowContent = false
    await tick()
    dialog.querySelector<HTMLElement>('[aria-current="page"]')?.focus()
  }

  function cancel(event: Event) {
    event.preventDefault()
    if (query) {
      query = ''
      currentResult = 0
    } else {
      void workspace.closeSettings()
    }
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing) return
    if (matchesShortcut(event, shortcuts.escape)) {
      event.stopPropagation()
      cancel(event)
      return
    }
    if (matchesShortcut(event, shortcuts.focusSettings) && !compact && !isEditingTarget(event.target)) {
      event.preventDefault()
      searchInput.focus()
    }
    if (event.target !== searchInput || !results.length) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      currentResult = (currentResult + step + results.length) % results.length
      void tick().then(() => dialog.querySelector('.search-selected')?.scrollIntoView({ block: 'nearest' }))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      void pick(results[currentResult]?.id ?? results[0].id)
    }
  }

  async function logout() {
    if (!await workspace.canLeaveSettings()) return
    const ok = await workspace.confirm({
      title: '退出登录',
      description: '确定要退出当前账号吗？',
      confirmLabel: '退出登录',
      danger: true,
    })
    if (!ok) return
    leaving = true
    try { await workspace.logout() }
    catch (error) { workspace.report(error) }
    finally { leaving = false }
  }
</script>

<dialog bind:this={dialog} class="settings-dialog" aria-label="设置中心" oncancel={cancel} onkeydown={onKeydown}>
  <div class="settings-shell" class:settings-show-content={showContent}>
    <section class="settings-content" inert={!showContent}>
      <header class="settings-header">
        <div class="settings-heading">
          <button type="button" class="button quiet compact settings-back" onclick={() => void back()}><ArrowLeft size={14} /> 设置</button>
          <div class="settings-title">
            <h2>{entry.label}</h2>
            {#if entry.scope === 'workspace'}<span class="scope-tag">影响所有成员</span>{/if}
          </div>
          <p class="muted">{entry.description}</p>
        </div>
        <button bind:this={pageClose} type="button" class="icon-button" aria-label="关闭设置中心" title="关闭设置中心"
          onclick={() => void workspace.closeSettings()}><X size={19} /></button>
      </header>

      <div class="settings-pane">
        {#if showContent && entry.id === active && workspace.user}
          {#key active}
            {#await loadSettingsPanel(active, lazyRetry)}
              <div class="lazy-pane"><span class="spinner"></span> 正在加载面板…</div>
            {:then m}
              {@const LazyPanel = m.default}
              <LazyPanel {workspace} user={workspace.user} admin={isAdmin} />
            {:catch}
              <div class="lazy-pane">
                <span>面板加载失败</span>
                <button type="button" class="button quiet compact" onclick={() => { lazyRetry += 1 }}>重试</button>
              </div>
            {/await}
          {/key}
        {/if}
      </div>
    </section>

    <nav class="settings-nav" aria-label="设置分类" inert={compact && showContent}>
      <div class="settings-nav-heading">
        <h2>设置</h2>
        <button bind:this={navClose} type="button" class="icon-button" title="关闭设置中心" aria-label="关闭设置中心"
          onclick={() => void workspace.closeSettings()}><X size={19} /></button>
      </div>
      <label class="search-field settings-search">
        <Search size={15} />
        <input bind:this={searchInput} bind:value={query} oninput={() => { currentResult = 0 }} aria-label="搜索设置" placeholder="搜索设置" />
      </label>

      {#each groups as group (group.id)}
        <div class="settings-nav-group">
          <h3>{group.label}</h3>
          {#each group.items as item (item.id)}
            <button type="button" class:active={active === item.id} class:search-selected={Boolean(normalizedQuery) && results[currentResult]?.id === item.id}
              aria-current={active === item.id ? 'page' : undefined} onclick={() => void pick(item.id)}>
              <item.icon size={15} /> {item.label}
            </button>
          {/each}
        </div>
      {:else}
        <p class="settings-no-match muted" role="status">没有匹配的设置</p>
      {/each}

      <div class="settings-nav-foot">
        <button type="button" class="danger-nav" disabled={leaving} onclick={() => void logout()}>
          <LogOut size={15} /> 退出登录
        </button>
      </div>
    </nav>
  </div>
  <ToastStack {workspace} inDialog />
</dialog>
