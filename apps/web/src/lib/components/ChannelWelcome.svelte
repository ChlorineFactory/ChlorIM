<script lang="ts">
  import { ArrowUpRight, Bot, FolderOpen, MessagesSquare, Sparkles } from 'lucide-svelte'
  import type { Channel } from '@chiorim/shared'
  import type { Workspace } from '$lib/stores/workspace.svelte'
  import RoomIcon from './RoomIcon.svelte'

  let { workspace, channel, title, startChat, addProject }: {
    workspace: Workspace; channel: Channel; title: string
    startChat?: (username?: string) => void; addProject?: () => void
  } = $props()
  const dm = $derived(channel.type === 'dm')
  const agent = $derived(workspace.roomAgents.find(m => m.id === workspace.remoteHost?.id)
    ?? workspace.roomAgents.find(m => m.online) ?? workspace.roomAgents[0])
  const writable = $derived(workspace.hasPerm('send_messages', channel))
</script>

<section aria-label="开始对话">
  <div class="mark"><RoomIcon type={channel.type} size={28} /></div>
  <h2>{dm ? '与 ' + title + ' 的对话' : '欢迎来到 ' + title}</h2>
  <p>{channel.topic || (!writable ? '此频道为只读频道。' : dm ? '在下方写下第一条消息。' : '在这里讨论项目、分享文件，或邀请 Agent 一起工作。')}</p>
  {#if channel.system_context}<small><Sparkles size={13} /> 已启用频道共享上下文</small>{/if}
  {#if writable}
    <div class="choices">
      <button type="button" onclick={() => startChat?.()}>
        <MessagesSquare size={19} /><span>写消息</span><ArrowUpRight size={14} />
      </button>
      {#if !dm && workspace.hasPerm('trigger_bots', channel)}
        <button type="button" onclick={() => agent ? startChat?.(agent.username) : void workspace.settings.open('bots')}>
          <Bot size={19} /><span>{agent ? '提及 @' + agent.username : '接入 Agent'}</span><ArrowUpRight size={14} />
        </button>
      {/if}
      {#if !dm && channel.effective_work_dir && workspace.canOpenRightPanel('code')}
        <button type="button" onclick={() => workspace.openRightPanel('code')}>
          <FolderOpen size={19} /><span>浏览代码</span><ArrowUpRight size={14} />
        </button>
      {:else if !dm && !channel.effective_work_dir && workspace.user?.is_admin}
        <button type="button" onclick={() => addProject?.()}>
          <FolderOpen size={19} /><span>添加项目</span><ArrowUpRight size={14} />
        </button>
      {/if}
    </div>
  {/if}
</section>

<style>
  section { align-self: center; margin: auto; max-width: 100%; padding: 28px 20px; text-align: center; }
  .mark { width: 60px; height: 60px; display: grid; place-items: center; margin: 0 auto 18px; border-radius: 19px; background: var(--active); color: var(--accent-text); }
  h2 { font-size: clamp(21px, 3vw, 27px); font-weight: 700; letter-spacing: -.025em; overflow-wrap: anywhere; }
  p { color: var(--muted); max-width: 52ch; margin: 7px auto 0; overflow-wrap: anywhere; }
  small { display: inline-flex; align-items: center; gap: 5px; color: var(--accent-text); margin-top: 8px; }
  .choices { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; margin-top: 26px; }
  button { display: flex; align-items: center; gap: 10px; padding: 14px; border-radius: 12px; border: 1px solid var(--stroke-strong); background: var(--card); color: var(--accent-text); font-weight: 580; }
  button:hover { border-color: var(--accent); background: var(--active); }
  button span { flex: 1; min-width: 65px; max-width: 18ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; color: var(--text); }
  button :global(svg:last-child) { color: var(--dim); }
  @media (max-width: 620px) {
    .choices { flex-direction: column; max-width: 280px; margin: 20px auto 0; }
    button { padding-block: 11px; }
    button span { max-width: none; }
  }
</style>
