<script lang="ts">
  import { Code2, FolderOpen, GitBranch, Monitor, Terminal } from 'lucide-svelte'
  import { copyText } from '$lib/api'
  import { shortPath } from '$lib/format'
  import type { RightPanelMode, Workspace } from '$lib/stores/workspace.svelte'

  let { workspace, path, toggle, openRight, openDevices }: {
    workspace: Workspace; path: string; toggle: (mode: RightPanelMode) => void; openRight: boolean; openDevices: (id: string) => void
  } = $props()
  const host = $derived(workspace.remoteHost)
  const tools = [
    { id: 'code', name: '代码', icon: Code2 },
    { id: 'git', name: 'Git', icon: GitBranch },
    { id: 'terminal', name: '终端', icon: Terminal },
  ] as const
</script>

<div class="project-bar" role="group" aria-label="项目工作台">
  {#if host}
    <button class="device" type="button" class:offline={!host.online} title={'查看设备 · ' + host.name}
      aria-label={'查看设备 ' + host.name + (host.online ? ' 在线' : ' 离线')} onclick={() => openDevices(host.id)}>
      <Monitor size={14} /><span>{host.name}</span>{host.online ? '在线' : '离线'}
    </button>
  {/if}
  <button class="path" type="button" title={'复制执行目录：' + path}
    onclick={() => void copyText(path).then(() => workspace.toast('已复制目录路径', 'success')).catch(e => workspace.report(e))}>
    <FolderOpen size={14} /><span>{shortPath(path)}</span>
  </button>
  {#each tools as tool (tool.id)}
    {#if workspace.canOpenRightPanel(tool.id)}
      <button type="button" class="tool" aria-pressed={openRight && workspace.rightMode === tool.id}
        onclick={() => toggle(tool.id)}><tool.icon size={15} />{tool.name}</button>
    {/if}
  {/each}
</div>

<style>
  .project-bar, .device, button { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .project-bar { padding: 4px 14px; font-size: 12px; background: var(--card); border-bottom: 1px solid var(--stroke); color: var(--muted); }
  .device:hover { text-decoration: underline; }
  .device { min-height: 30px; max-width: 36%; color: var(--accent-text); flex: none; white-space: nowrap; }
  .device :global(svg), .path :global(svg) { flex: none; }
  .device.offline { color: var(--amber); }
  .device span, .path span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .path { margin-right: auto; font-family: var(--mono); }
  .path:hover { color: var(--accent-text); }
  .tool { flex: none; min-height: 30px; padding: 0 9px; border-radius: 7px; font-weight: 550; }
  .tool:hover, .tool[aria-pressed=true] { color: var(--accent-text); background: var(--active); }
  @media (max-width: 680px) {
    .project-bar { padding: 0 8px; gap: 4px; }
    .tool { min-height: 40px; padding: 0 6px; }
    .device { max-width: 30%; }
    .device span { display: none; }
  }
</style>
