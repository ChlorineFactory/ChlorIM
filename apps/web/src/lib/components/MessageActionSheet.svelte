<script lang="ts">
  import { SmilePlus } from 'lucide-svelte'
  import { QUICK_EMOJIS } from '$lib/presets'
  import Dialog from './Dialog.svelte'
  import type { MenuItem } from './Menu.svelte'

  let { items, close, react, openEmoji }: {
    items: MenuItem[]
    close: () => void
    react: (emoji: string) => void
    openEmoji: () => void
  } = $props()

  const quickReactions = QUICK_EMOJIS.slice(0, 6)

  function pick(action: () => void) {
    close()
    action()
  }
</script>

<Dialog title="消息操作" {close} bottom>
  <div class="quick-reactions" role="group" aria-label="常用表情回应">
    {#each quickReactions as emoji (emoji)}
      <button type="button" class="icon-button" title={'回应 ' + emoji} aria-label={'回应 ' + emoji}
        onclick={() => pick(() => react(emoji))}>{emoji}</button>
    {/each}
    <button type="button" class="icon-button" title="更多表情" aria-label="更多表情" onclick={() => pick(openEmoji)}>
      <SmilePlus size={16} />
    </button>
  </div>
  {#each items as item (item.id)}
    {#if item.separatorBefore}<hr />{/if}
    <button type="button" class="sheet-item" class:danger={item.danger} disabled={item.disabled}
      onclick={() => pick(item.onSelect)}>
      {#if item.icon}<item.icon size={16} />{/if}
      <span><strong>{item.label}</strong>{#if item.hint}<small>{item.hint}</small>{/if}</span>
    </button>
  {/each}
</Dialog>

<style>
  .quick-reactions { display: flex; flex-wrap: wrap; gap: 3px; margin-bottom: 8px; }
  .quick-reactions .icon-button { min-width: 40px; min-height: 40px; font-size: 17px; }
  .sheet-item { display: flex; width: 100%; align-items: center; gap: 10px; min-height: 40px; padding: 6px 8px; border-radius: 6px; text-align: start; font-size: 13px; }
  .sheet-item:hover, .sheet-item:focus-visible { background: var(--hover); }
  .sheet-item.danger { color: var(--red-text); }
  strong, small { display: block; }
  hr { margin: 4px 0; border: 0; border-top: 1px solid var(--stroke); }
</style>
