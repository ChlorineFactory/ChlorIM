<script lang="ts">
  import { AtSign, Bot, MessageCircle, Moon, X } from 'lucide-svelte'
  import Avatar from './Avatar.svelte'
  import { formatStamp } from '$lib/format'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace }: { workspace: Workspace } = $props()

  const pop = $derived(workspace.popoverUser)
  const member = $derived(pop ? workspace.directory[pop.userId] : undefined)
  const online = $derived(member ? (workspace.presence[member.id]?.online ?? member.online) : false)
  const runtime = $derived(member ? (workspace.presence[member.id]?.runtime ?? member.bot?.runtime_meta ?? null) : null)
  const isDnd = $derived(Boolean(member?.dnd_until && member.dnd_until > Date.now()))
  const isMe = $derived(Boolean(member && workspace.user?.id === member.id))

  const left = $derived(pop && typeof window !== 'undefined' ? Math.max(8, Math.min(pop.x + 8, window.innerWidth - 290)) : 0)
  const top = $derived(pop && typeof window !== 'undefined' ? Math.max(8, Math.min(pop.y + 8, window.innerHeight - 260)) : 0)

  function close() {
    workspace.popoverUser = null
  }

  $effect(() => {
    if (!pop || !member) return
    const release = workspace.registerFloatingLayer(close)
    function dismissOutside(event: MouseEvent) {
      if (event.target instanceof Element && !event.target.closest('.user-popover')) close()
    }
    window.addEventListener('click', dismissOutside)
    return () => {
      window.removeEventListener('click', dismissOutside)
      release()
    }
  })

  async function startDm() {
    if (!member) return
    close()
    await workspace.dm(member.id)
  }

  function mentionUser() {
    if (!member || !workspace.activeId) return
    workspace.drafts.append(workspace.activeId, workspace.threadId, `@${member.username} `)
    close()
  }
</script>

{#if pop && member}
  <div class="user-popover" style={`left:${left}px;top:${top}px`} role="dialog" aria-label="成员资料" tabindex="-1">
    <div class="user-popover-head">
      <Avatar user={member} size={46} {online} status={member.presence_status} />
      <div class="user-popover-ident">
        <strong>{member.display_name}</strong>
        <span>@{member.username}</span>
        {#if member.kind === 'bot'}
          <span class="bot-tag"><Bot size={10} /> {member.bot?.mode ?? 'bot'}{member.bot?.model ? ` · ${member.bot.model}` : ''}</span>
        {:else if isDnd}
          <span class="dnd-pill"><Moon size={10} /> 免打扰至 {formatStamp(member.dnd_until!)}</span>
        {/if}
      </div>
      <button type="button" class="icon-button" onclick={close} aria-label="关闭" title="关闭"><X size={14} /></button>
    </div>

    {#if member.status_text}
      <p class="user-popover-status">{member.status_text}</p>
    {/if}
    {#if member.bio}
      <p class="user-popover-bio">{member.bio}</p>
    {/if}
    {#if runtime}
      <div class="user-popover-runtime">设备：{runtime.hostname} ({runtime.driver})</div>
    {/if}
    {#if member.roles?.length}
      <div class="user-popover-roles">
        {#each member.roles as r (r.id)}
          <span class="role-pill" style={r.color ? `border-color:${r.color};color:${r.color}` : ''}>{r.name}</span>
        {/each}
      </div>
    {/if}

    <div class="user-popover-actions">
      {#if !isMe}
        <button type="button" class="button primary compact" onclick={() => void startDm()}>
          <MessageCircle size={13} /> 发私聊
        </button>
      {/if}
      <button type="button" class="button quiet compact" onclick={mentionUser}>
        <AtSign size={13} /> @TA
      </button>
    </div>
  </div>
{/if}
