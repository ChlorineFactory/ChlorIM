<script lang="ts">
  import { onMount, type Snippet } from 'svelte'

  let { count, label, initial = 0, position, children }: {
    count: number
    label: string
    initial?: number
    position?: (top: number) => void
    children: Snippet<[number]>
  } = $props()

  let viewport: HTMLDivElement
  let height = $state(0)
  let top = $state(0)
  let rowHeight = $state(23)
  const first = $derived(Math.max(0, Math.floor(top / rowHeight) - 12))
  const length = $derived(Math.min(count - first, Math.ceil(height / rowHeight) + 26))

  export function reveal(index: number) {
    viewport.scrollTop = Math.max(0, (index + 0.5) * rowHeight - viewport.clientHeight / 2)
    top = viewport.scrollTop
  }

  onMount(() => {
    if (window.matchMedia('(hover: none), (max-width: 680px)').matches) rowHeight = 32
    viewport.scrollTop = initial
    top = viewport.scrollTop
  })
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex (keyboard scroll region) -->
<div class="wb-code-scroll" bind:this={viewport} bind:clientHeight={height} role="region" aria-label={label} tabindex="0"
  onscroll={() => { top = viewport.scrollTop; position?.(top) }}>
  <div class="canvas" style:height={count * rowHeight + 'px'} style:--row-height={rowHeight + 'px'}>
    <div style:padding-top={first * rowHeight + 'px'}>
      {#each Array(Math.max(0, length)) as _, offset (first + offset)}
        {@render children(first + offset)}
      {/each}
    </div>
  </div>
</div>

<style>
  .wb-code-scroll { overscroll-behavior: contain; overflow-anchor: none; }
  .canvas { min-width: 100%; width: max-content; font: 12px/var(--row-height) var(--mono); tab-size: 2; }
</style>
