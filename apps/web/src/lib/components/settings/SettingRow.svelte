<script lang="ts">
  import type { Snippet } from 'svelte'

  let { label, hint, icon, children }: {
    label: string
    hint?: string
    icon?: Snippet
    children: Snippet
  } = $props()
</script>

<label class="toggle-row">
  <span class="toggle-label">
    {@render icon?.()}
    <span>
      <strong>{label}</strong>
      {#if hint}<small>{hint}</small>{/if}
    </span>
  </span>
  {@render children()}
</label>
