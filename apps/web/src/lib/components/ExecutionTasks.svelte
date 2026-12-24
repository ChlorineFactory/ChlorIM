<script lang="ts">
  import { Clock, Loader, Square } from 'lucide-svelte'
  import type { OpsOverview } from '@chiorim/shared'
  import { formatStamp } from '$lib/format'
  import { errorText } from '$lib/api'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace, overview, botId, refresh }: {
    workspace: Workspace
    overview: OpsOverview
    botId?: string
    refresh: () => void
  } = $props()

  const tasks = $derived([
    ...overview.active_runs.filter(run => !botId || run.bot_id === botId),
    ...overview.queued_runs.filter(run => !botId || run.bot_id === botId),
  ])
  let busy = $state('')
  let error = $state('')

  async function stop(messageId: string, queued: boolean) {
    if (busy) return
    const label = queued ? '取消排队' : '中止任务'
    const ok = await workspace.confirm({
      title: label + '？', confirmLabel: label, danger: true,
      description: queued ? '任务将从队列中移除。如果已经开始执行，将中止本次运行。' : '将停止这次执行，已经完成的文件改动不会回滚。',
    })
    if (!ok) return
    busy = messageId
    error = ''
    try {
      await workspace.abort(messageId, { waitForAck: true })
      refresh()
    } catch (failure) { error = errorText(failure) }
    finally { busy = '' }
  }
</script>

{#if tasks.length}
  <section class="tasks" aria-label="运行与排队任务">
    {#each tasks as task (task.message_id)}
      {@const room = workspace.channels.find(channel => channel.id === task.channel_id)}
      {@const queued = 'created_at' in task}
      <div class="task">
        {#if queued}<Clock size={14} />{:else}<Loader size={14} />{/if}
        <div>
          <strong>{queued ? '排队中' : '运行中'}</strong>
          {#if !botId}@{task.bot_username} · {/if}
          {room ? room.type === 'dm' ? '私聊' : '# ' + room.name : '不可访问的频道'}
          <small>{formatStamp('created_at' in task ? task.created_at : task.started_at)}</small>
        </div>
        {#if room}
          <button type="button" class="button quiet compact danger-on-hover" disabled={Boolean(busy)}
            onclick={() => void stop(task.message_id, queued)}>
            <Square size={11} /> {queued ? '取消排队' : '中止任务'}
          </button>
        {/if}
      </div>
    {/each}
    {#if error}<p class="form-error" role="alert">{error}</p>{/if}
  </section>
{/if}

<style>
  .tasks { display: grid; gap: 6px; }
  .task { display: grid; grid-template-columns: 16px minmax(0, 1fr) auto; gap: 8px; align-items: center; padding: 8px; border: 1px solid var(--stroke); border-radius: 8px; font-size: 12px; overflow-wrap: anywhere; }
  strong { color: var(--accent-text); margin-right: 4px; }
  small { display: block; color: var(--muted); }
  button { white-space: nowrap; }
  @media (max-width: 680px) { .task button { min-height: 40px; } }
</style>
