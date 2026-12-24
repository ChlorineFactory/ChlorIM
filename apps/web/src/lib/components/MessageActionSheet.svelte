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

  const shortcuts = ['quote', 'thread', 'copy', 'forward']
  const primary = $derived(shortcuts.flatMap(id => items.filter(item => item.id === id)))
  const more = $derived(items.filter(item => !shortcuts.includes(item.id)))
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
  <div class="shortcuts" role="group" aria-label="常用操作">
    {#each primary as item (item.id)}
      <button type="button" aria-label={item.label} disabled={item.disabled} onclick={() => pick(item.onSelect)}>
        {#if item.icon}<item.icon size={18} />{/if}
        {item.id === 'thread' ? '讨论串' : item.label}
      </button>
    {/each}
  </div>
  {#each more as item (item.id)}
    {#if item.separatorBefore}<hr />{/if}
    <button type="button" class="sheet-item" class:danger={item.danger} disabled={item.disabled}
      onclick={() => pick(item.onSelect)}>
      {#if item.icon}<item.icon size={16} />{/if}
      <span><strong>{item.label}</strong>{#if item.hint}<small>{item.hint}</small>{/if}</span>
    </button>
  {/each}
</Dialog>

<style>
  .quick-reactions { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 2px; margin-bottom: 8px; }
  .quick-reactions .icon-button { min-width: 0; width: 100%; min-height: 42px; font-size: 17px; }
  .shortcuts { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 5px; margin-bottom: 10px; }
  .shortcuts button { display: grid; place-items: center; gap: 5px; min-height: 64px; padding-block: 8px; border-radius: 9px; background: var(--hover); font-size: 12px; }
  .shortcuts button:active { background: var(--active); }
  .sheet-item { display: flex; width: 100%; align-items: center; gap: 10px; min-height: 44px; padding: 6px 8px; border-radius: 6px; text-align: start; font-size: 13px; }
  .sheet-item:hover, .sheet-item:focus-visible { background: var(--hover); }
  .sheet-item.danger { color: var(--red-text); }
  strong, small { display: block; }
  hr { margin: 4px 0; border: 0; border-top: 1px solid var(--stroke); }
</style>
