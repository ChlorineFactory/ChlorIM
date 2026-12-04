<script lang="ts">
  import type { Snippet } from 'svelte'

  let { title, description, actions, children }: {
    title: string | Snippet
    description?: string | Snippet
    actions?: Snippet
    children?: Snippet
  } = $props()
</script>

<section class="settings-section">
  <header>
    <div>
      <h3>{#if typeof title === 'string'}{title}{:else}{@render title()}{/if}</h3>
      {#if description}
        <p class="muted">{#if typeof description === 'string'}{description}{:else}{@render description()}{/if}</p>
      {/if}
    </div>
    {@render actions?.()}
  </header>
  {@render children?.()}
</section>

<style>
  .settings-section {
    display: grid;
    gap: 12px;
    padding: 14px 16px;
    border: 1px solid var(--stroke);
    border-radius: 8px;
    background: var(--card);
    min-width: 0;
  }
  header { display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 8px; }
  header > div { flex: 1 1 185px; min-width: 0; }
  h3 { display: flex; align-items: center; gap: 6px; font-size: 13.5px; font-weight: 640; }
  p { font-size: 12px; margin-top: 2px; }
</style>
