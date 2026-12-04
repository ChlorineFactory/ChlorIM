<script lang="ts" module>
  type Icon = typeof import('lucide-svelte').MoreHorizontal

  export type MenuItem = {
    id: string
    label: string
    hint?: string
    icon?: Icon
    danger?: boolean
    disabled?: boolean
    active?: boolean
    separatorBefore?: boolean
    onSelect: () => void
  }
</script>

<script lang="ts">
  import { onMount } from 'svelte'
  import type { Snippet } from 'svelte'

  type TriggerProps = {
    'aria-haspopup': 'menu'
    'aria-expanded': boolean
    onclick: (event: MouseEvent) => void
    onkeydown: (event: KeyboardEvent) => void
  }

  let { items, trigger, label, point, onClose }: {
    items: MenuItem[]
    trigger?: Snippet<[TriggerProps]>
    label: string
    point?: { x: number; y: number }
    onClose?: () => void
  } = $props()

  let panel: HTMLDivElement
  let anchor: HTMLElement | null = null
  let open = $state(false)

  function buttons() {
    return Array.from(panel.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'))
  }

  function positionMenu() {
    if (!panel.matches(':popover-open')) return
    const target = point ? { top: point.y, bottom: point.y, right: point.x } : anchor?.getBoundingClientRect()
    if (!target) return
    const gap = 6
    const availableBelow = window.innerHeight - target.bottom - gap * 2
    const availableAbove = target.top - gap * 2
    const above = panel.scrollHeight > availableBelow && availableAbove > availableBelow
    panel.style.maxHeight = `${Math.max(0, above ? availableAbove : availableBelow)}px`
    const { width, height } = panel.getBoundingClientRect()
    const left = point ? target.right : target.right - width
    panel.style.left = `${Math.max(gap, Math.min(left, window.innerWidth - width - gap))}px`
    panel.style.top = `${above ? target.top - gap - height : target.bottom + gap}px`
  }

  function show(triggerElement: HTMLElement | null) {
    anchor = triggerElement
    panel.showPopover()
    open = true
    positionMenu()
    const first = buttons()[0] ?? panel
    first.focus({ preventScroll: true })
  }

  function close(restoreFocus = false) {
    if (panel.matches(':popover-open')) panel.hidePopover()
    open = false
    if (restoreFocus && anchor?.isConnected) anchor.focus({ preventScroll: true })
    onClose?.()
  }

  onMount(() => {
    if (point) show(document.activeElement instanceof HTMLElement ? document.activeElement : null)
  })

  function toggle(event: MouseEvent) {
    if (open) close(true)
    else if (event.currentTarget instanceof HTMLElement) show(event.currentTarget)
  }

  function onTriggerKey(event: KeyboardEvent) {
    if (event.key !== 'ArrowDown' && event.key !== 'Enter' && event.key !== ' ') return
    if (!(event.currentTarget instanceof HTMLElement)) return
    event.preventDefault()
    if (!open) show(event.currentTarget)
  }

  function onMenuKey(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
      return
    }
    if (event.key === 'Tab') {
      close(true)
      return
    }
    const choices = buttons()
    if (!choices.length) return
    const current = choices.indexOf(document.activeElement as HTMLButtonElement)
    const last = choices.length - 1
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? last
      : event.key === 'ArrowDown' ? (current + 1) % choices.length
      : event.key === 'ArrowUp' ? (current <= 0 ? last : current - 1)
      : -1
    if (next < 0) return
    event.preventDefault()
    choices[next].focus()
  }

  $effect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return
      if (!panel.contains(event.target) && (point || !anchor?.contains(event.target))) close()
    }
    window.addEventListener('pointerdown', outside)
    window.addEventListener('resize', positionMenu)
    window.addEventListener('scroll', positionMenu, true)
    return () => {
      window.removeEventListener('pointerdown', outside)
      window.removeEventListener('resize', positionMenu)
      window.removeEventListener('scroll', positionMenu, true)
    }
  })
</script>

{@render trigger?.({ 'aria-haspopup': 'menu', 'aria-expanded': open, onclick: toggle, onkeydown: onTriggerKey })}

<div bind:this={panel} class="action-menu" popover="manual" role="menu" aria-label={label} onkeydown={onMenuKey} tabindex="-1">
  {#each items as item (item.id)}
    {#if item.separatorBefore}<hr />{/if}
    <button type="button" role="menuitem" tabindex="-1" class:active={item.active} class:danger={item.danger}
      disabled={item.disabled} onclick={() => { close(true); item.onSelect() }}>
      {#if item.icon}<item.icon size={16} aria-hidden="true" />{/if}
      <span>
        <strong>{item.label}</strong>
        {#if item.hint}<small>{item.hint}</small>{/if}
      </span>
    </button>
  {/each}
</div>

<style>
  .action-menu {
    position: fixed;
    inset: auto;
    margin: 0;
    min-width: min(208px, calc(100vw - 12px));
    max-width: min(310px, calc(100vw - 12px));
    overflow: auto;
    padding: 5px;
    border: 1px solid var(--stroke-strong);
    border-radius: 8px;
    box-shadow: var(--shadow);
    color: var(--text);
    background: var(--card);
  }
  button {
    display: flex;
    width: 100%;
    min-height: 32px;
    align-items: center;
    gap: 8px;
    padding: 5px 8px;
    border-inline-start: 2px solid transparent;
    border-radius: 5px;
    text-align: left;
  }
  button:hover:not(:disabled), button:focus-visible { background: var(--hover); }
  button.active { border-inline-start-color: var(--accent); color: var(--accent-text); }
  button.danger { color: var(--red-text); }
  strong { display: block; font-size: 13px; font-weight: 600; }
  small { display: block; }
  hr { margin: 4px 3px; border: 0; border-top: 1px solid var(--stroke); }
  @media (hover: none) { button { min-height: 40px; } }
</style>
