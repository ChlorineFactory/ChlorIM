<script lang="ts">
  import { onMount } from 'svelte'
  import type { Snippet } from 'svelte'
  import { X } from 'lucide-svelte'
  let { title, children, close, wide = false, bottom = false }: {
    title: string; children: Snippet; close: () => void; wide?: boolean; bottom?: boolean
  } = $props()
  let dialog: HTMLDialogElement
  const titleId = `dialog-title-${Math.random().toString(36).slice(2, 10)}`
  onMount(() => {
    dialog.showModal()
    return () => dialog.close()
  })
</script>

<dialog bind:this={dialog} class:wide class:bottom aria-labelledby={titleId} oncancel={(event) => { event.preventDefault(); close() }}>
  <div class="dialog-header">
    <h2 id={titleId}>{title}</h2>
    <button class="icon-button" type="button" title="关闭" aria-label="关闭" onclick={close}><X size={19} /></button>
  </div>
  <div class="dialog-body">{@render children()}</div>
</dialog>
