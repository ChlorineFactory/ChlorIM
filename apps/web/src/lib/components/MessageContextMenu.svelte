<script lang="ts">
  import Menu from './Menu.svelte'
  import type { MenuItem } from './Menu.svelte'

  let { point, items, close }: {
    point: { x: number; y: number }
    items: MenuItem[]
    close: () => void
  } = $props()
</script>

<Menu label="消息操作" {items} {point} onClose={close} />
