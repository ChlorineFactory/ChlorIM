<script lang="ts">
  import { Check, Cloud, Laptop, Monitor, Plug } from 'lucide-svelte'

  type Mode = 'local' | 'bridge' | 'provider' | 'hermes'
  let { value, locked, admin, enabled, count, select }: {
    value: Mode; locked: boolean; admin: boolean; enabled?: boolean; count: number; select: (mode: Mode) => void
  } = $props()

  const options = $derived([
    { id: 'local', title: '本机直连', icon: Monitor, disabled: !admin || enabled === false,
      hint: !admin ? '仅管理员可创建' : enabled === false ? '服务器已关闭' : 'CLI 在服务器上运行' },
    { id: 'bridge', title: '远程设备', icon: Laptop, disabled: false, hint: '电脑或 Docker 宿主机' },
    { id: 'provider', title: '模型服务', icon: Cloud, disabled: false, hint: count ? '通过 API 调用模型' : '需先添加服务商' },
    { id: 'hermes', title: 'Hermes', icon: Plug, disabled: false, hint: '使用原生平台插件' },
  ] as const)
</script>

{#if locked}
  <p class="muted">接入方式：{options.find(option => option.id === value)?.title} · 创建后不可更改</p>
{:else}
  <div class="modes" role="group" aria-label="接入方式">
    {#each options as option (option.id)}
      <button type="button" aria-label={option.title} aria-pressed={value === option.id}
        disabled={option.disabled} onclick={() => select(option.id)}>
        <span><option.icon size={15} />{option.title}{#if value === option.id}<Check size={14} />{/if}</span>
        <small>{option.hint}</small>
      </button>
    {/each}
  </div>
{/if}

<style>
  .modes { display: grid; gap: 7px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  button { background: var(--card); border: 1px solid var(--stroke); border-radius: 8px; text-align: left; padding: 9px; }
  button:hover:not(:disabled) { border-color: var(--accent); }
  button[aria-pressed=true] { border-color: var(--accent); color: var(--accent-text); background: var(--active); }
  button:disabled { opacity: 0.65; }
  span { display: flex; gap: 6px; font-size: 13px; align-items: center; font-weight: 600; }
  small { display: block; color: var(--muted); font-size: 11px; margin-top: 3px; }
</style>
