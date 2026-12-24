<script lang="ts">
  import { onMount } from 'svelte'

  let { shell, account, wide }: { shell: HTMLDivElement; account: string; wide: boolean } = $props()
  const storageKey = $derived('chiorim:workbench-width:' + account + (wide ? ':wide' : ''))
  const min = 320
  let max = $state(min)
  let width = $state(min)
  let drag = $state<{ pointer: number; start: number; width: number; previous: string }>()
  let handle: HTMLDivElement

  onMount(() => {
    const panel = handle.parentElement!
    const chat = shell.querySelector<HTMLElement>('.chat-main')!
    try {
      const saved = Number(localStorage.getItem(storageKey))
      if (Number.isInteger(saved) && saved >= min) resize(saved)
    } catch { /* Resizing also works without storage. */ }
    const observer = new ResizeObserver(() => {
      width = panel.offsetWidth
      max = Math.max(min, width + chat.offsetWidth - 340)
    })
    observer.observe(chat)
    observer.observe(panel)
    return () => {
      observer.disconnect()
      shell.style.removeProperty('--preferred-panel')
    }
  })

  function resize(value: number) {
    shell.style.setProperty('--preferred-panel', value + 'px')
  }

  function save() {
    try {
      const current = shell.style.getPropertyValue('--preferred-panel')
      if (current) localStorage.setItem(storageKey, String(parseInt(current)))
      else localStorage.removeItem(storageKey)
    } catch { /* Optional preference. */ }
  }

  function reset() {
    shell.style.removeProperty('--preferred-panel')
    save()
  }

  function begin(event: PointerEvent) {
    if (event.button !== 0 || drag) return
    handle.setPointerCapture(event.pointerId)
    drag = { pointer: event.pointerId, start: event.clientX, width, previous: shell.style.getPropertyValue('--preferred-panel') }
  }

  function move(event: PointerEvent) {
    if (drag?.pointer !== event.pointerId) return
    resize(Math.round(Math.max(min, Math.min(max, drag.width + drag.start - event.clientX))))
  }

  function finish(event: PointerEvent) {
    if (drag?.pointer !== event.pointerId) return
    if (event.type === 'pointerup') save()
    else shell.style.setProperty('--preferred-panel', drag.previous)
    drag = undefined
  }

  function keydown(event: KeyboardEvent) {
    const step = event.shiftKey ? 80 : 16
    const values: Record<string, number> = { ArrowLeft: width + step, ArrowRight: width - step, Home: min, End: max }
    if (event.key === 'Enter') reset()
    else if (Object.hasOwn(values, event.key)) {
      resize(Math.max(min, Math.min(max, values[event.key])))
      save()
    } else return
    event.preventDefault()
    event.stopPropagation()
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (ARIA window splitter is a focusable separator) -->
<div class="splitter" class:dragging={drag} bind:this={handle} tabindex="0" role="separator" aria-orientation="vertical"
  aria-label="工作台宽度" aria-valuenow={width} aria-valuemin={min} aria-valuemax={max} aria-valuetext={width + ' 像素'}
  title="拖动或按左右键调整宽度，双击或按回车恢复默认"
  onpointerdown={begin} onpointermove={move} onpointerup={finish} onpointercancel={finish} onlostpointercapture={finish}
  onkeydown={keydown} ondblclick={reset}>
  {#if drag}<span>{width} px</span>{/if}
</div>

<style>
  .splitter { position: absolute; z-index: 5; inset: 0 auto 0 -5px; width: 9px; cursor: col-resize; touch-action: none; user-select: none; }
  .splitter::before { content: ''; position: absolute; inset: 0 3px; border-radius: 2px; }
  .splitter:is(:hover, :focus-visible, .dragging)::before { background: var(--accent); }
  .splitter span { position: absolute; top: 10px; right: 12px; white-space: nowrap; background: var(--card); color: var(--accent-text); padding: 4px 8px; border: 1px solid var(--stroke); border-radius: 6px; font: 12px var(--mono); }
</style>
