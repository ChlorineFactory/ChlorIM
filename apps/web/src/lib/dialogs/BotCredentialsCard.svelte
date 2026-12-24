<script lang="ts">
  import { onMount } from 'svelte'
  import { Copy, Eye, EyeOff, KeyRound, Terminal } from 'lucide-svelte'
  import type { BotCredentials } from '@chiorim/shared'
  import { copyText } from '$lib/api'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace, credentials, done }: {
    workspace: Workspace; credentials: BotCredentials & { isHermes?: boolean }; done: () => void
  } = $props()
  let reveal = $state(false)
  let copied = $state(false)
  let title: HTMLHeadingElement

  onMount(() => {
    title.closest('.settings-pane')?.scrollTo(0, 0)
    title.focus({ preventScroll: true })
  })
  $effect(() => copied ? undefined : workspace.settings.trackDraft('credentials'))

  async function copy(value: string, label: string) {
    try {
      await copyText(value)
      copied = true
      workspace.toast(label + '已复制', 'success')
    } catch (failure) { workspace.report(failure) }
  }
</script>

<section class="credentials-card">
  <h3 bind:this={title} tabindex="-1"><KeyRound size={16} /> {credentials.isHermes ? '一次性 Hermes 平台凭据' : '一次性 Bridge 凭据'}</h3>
  <p>请立刻复制保存{credentials.isHermes ? '配置命令' : '连接命令'}或 Token（关闭后不可再查看，只可轮换重签）。</p>
  <div class="secret-row">
    <code>{reveal ? credentials.bot_token : 'chior_bot_••••••••••••••••••••••••'}</code>
    <button type="button" class="icon-button" aria-label={reveal ? '隐藏 Token' : '显示 Token'} title={reveal ? '隐藏 Token' : '显示 Token'} onclick={() => { reveal = !reveal }}>
      {#if reveal}<EyeOff size={15} />{:else}<Eye size={15} />{/if}
    </button>
    <button type="button" class="icon-button" aria-label="复制 Token" title="复制 Token" onclick={() => void copy(credentials.bot_token, 'Token')}>
      <Copy size={15} />
    </button>
  </div>
  <div class="row-actions" style="justify-content: flex-start;">
    <button type="button" class="button primary" onclick={() => void copy(credentials.connect_command, credentials.isHermes ? 'Hermes 配置命令' : '连接命令')}>
      <Terminal size={15} /> {credentials.isHermes ? '复制 Hermes 接入配置' : '复制 chior-bridge 连接命令'}
    </button>
  </div>
  {#if credentials.isHermes}
    <p class="muted">先在 Hermes 所在机器执行 <code>bash packages/hermes-adapter/install.sh</code> 安装插件，再将 <code>CHLORIM_URL</code> 与 <code>CHLORIM_BOT_TOKEN</code> 写入 <code>~/.hermes/.env</code>。</p>
  {:else}
    <p class="muted">可追加 <code>--cwd &lt;项目目录&gt; --allowed-roots &lt;根目录&gt;</code>，然后执行 <code>chior-bridge start</code> 或 <code>chior-bridge service install</code>。</p>
  {/if}
  <button type="button" class="button quiet" onclick={done}>{copied ? '完成，返回 Agent 列表' : '我已保存凭据'}</button>
</section>

<style>
  section { grid-template-columns: minmax(0, 1fr); gap: 12px; overflow-wrap: anywhere; }
  h3:focus { outline: none; }
  .secret-row { min-width: 0; }
  .button { white-space: normal; }
</style>
