<script lang="ts" generics="T">
  import type { Snippet } from 'svelte'

  let { title, size = 'modal', load, close, children }: {
    title: string
    size?: 'settings' | 'search' | 'modal'
    load: (retry: number) => Promise<{ default: T }>
    close: () => void
    children: Snippet<[T, () => void]>
  } = $props()
  let retry = $state(0)
</script>

{#await load(retry)}
  <div class="lazy-overlay">
    <div class={'lazy-card ' + size + '-size'} role="status"><span class="spinner"></span> 正在加载{title}…</div>
  </div>
{:then module}
  {@render children(module.default, close)}
{:catch}
  <div class="lazy-overlay">
    <div class="lazy-card modal-size" role="alert">
      <span>{title}加载失败</span>
      <button type="button" class="button quiet compact" onclick={() => { retry += 1 }}>重试</button>
      <button type="button" class="button quiet compact" onclick={close}>关闭</button>
    </div>
  </div>
{/await}
