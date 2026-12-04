<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { MessageSquare } from 'lucide-svelte'

  let { icon: Icon, title, description, actions }: {
    icon: typeof MessageSquare
    title: string
    description: string
    actions?: Snippet
  } = $props()
</script>

<div class="empty-state">
  <span class="empty-icon" aria-hidden="true"><Icon size={24} /></span>
  <h3>{title}</h3>
  <p>{description}</p>
  {@render actions?.()}
</div>

<style>
  .empty-state {
    display: grid;
    justify-items: center;
    align-content: center;
    align-self: stretch;
    gap: 6px;
    padding: 22px 14px;
    text-align: center;
    color: var(--muted);
  }
  .empty-icon { display: inline-flex; }
  h3 { color: var(--text); font-size: 14px; font-weight: 650; }
  p { max-width: 32ch; font-size: 12.5px; }
</style>
