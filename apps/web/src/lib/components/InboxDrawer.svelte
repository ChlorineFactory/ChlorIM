<script lang="ts">
  import { AtSign, BellRing, CheckCheck, CheckSquare, CornerUpLeft, Flag, Inbox, MessageSquare, ShieldAlert, Trash2 } from 'lucide-svelte'
  import type { InboxItem, Message, MessageReminder } from '@chiorim/shared'
  import { deleteReminder, listMyTasks, listReminders } from '$lib/api'
  import { formatStamp } from '$lib/format'
  import type { Workspace } from '$lib/stores/workspace.svelte'
  import EmptyState from './EmptyState.svelte'

  let { workspace }: { workspace: Workspace } = $props()
  let filter = $state<'all' | 'mention' | 'reply' | 'approval' | 'tasks' | 'reminders'>('all')
  let myTasks = $state<(Message & { channel_name: string })[]>([])
  let tasksLoading = $state(false)
  let reminders = $state<MessageReminder[]>([])
  let remindersLoading = $state(false)

  const items = $derived(workspace.inbox.filter(item => {
    if (filter === 'all') return true
    if (filter === 'reply') return item.kind === 'reply' || item.kind === 'thread'
    if (filter === 'mention' || filter === 'approval') return item.kind === filter
    return false
  }))

  async function loadTasks() {
    tasksLoading = true
    try { myTasks = await listMyTasks() }
    catch { myTasks = [] }
    finally { tasksLoading = false }
  }

  async function loadReminders() {
    remindersLoading = true
    try { reminders = await listReminders() }
    catch { reminders = [] }
    finally { remindersLoading = false }
  }

  async function cancelReminder(id: string) {
    try {
      await deleteReminder(id)
      reminders = reminders.filter(r => r.id !== id)
    } catch (e) {
      workspace.report(e)
    }
  }

  $effect(() => {
    if (filter === 'tasks') void loadTasks()
    else if (filter === 'reminders') void loadReminders()
  })

  async function jump(item: InboxItem) {
    if (!item.read_at) void workspace.markInboxItemRead(item.id)
    await workspace.jumpToMessage(item.channel_id, item.message_id)
  }

  const stageLabel: Record<string, string> = { todo: '待办', doing: '进行中', review: '待评审', done: '已完成' }
</script>

<div class="drawer-section inbox-drawer">
  <div class="inbox-tabs">
    <button type="button" class:active={filter === 'all'} onclick={() => { filter = 'all' }}>全部</button>
    <button type="button" class:active={filter === 'mention'} onclick={() => { filter = 'mention' }}>@提及</button>
    <button type="button" class:active={filter === 'reply'} onclick={() => { filter = 'reply' }}>回复</button>
    <button type="button" class:active={filter === 'approval'} onclick={() => { filter = 'approval' }}>待审批</button>
    <button type="button" class:active={filter === 'tasks'} onclick={() => { filter = 'tasks' }}>我的任务</button>
    <button type="button" class:active={filter === 'reminders'} onclick={() => { filter = 'reminders' }}>闹钟</button>
    {#if workspace.unreadInboxCount > 0 && filter !== 'tasks' && filter !== 'reminders'}
      <button type="button" class="icon-button" style="margin-left: auto;" title="全部标为已读" aria-label="全部标为已读"
        onclick={() => void workspace.markAllInboxItemsRead()}>
        <CheckCheck size={14} />
      </button>
    {/if}
  </div>

  {#if filter === 'tasks'}
    {#if tasksLoading && !myTasks.length}
      <div class="feed-status"><span class="spinner"></span> 载入指派给我的任务…</div>
    {:else}
      <div class="inbox-list">
        {#each myTasks as task (task.id)}
          <button type="button" class="inbox-card" onclick={() => void workspace.jumpToMessage(task.channel_id, task.id)}>
            <div class="inbox-card-head">
              <span class="inbox-kind"><CheckSquare size={12} /> {stageLabel[task.board_stage ?? 'todo'] ?? '待办'}</span>
              {#if task.board_priority}
                <span class={`prio-badge prio-${task.board_priority}`}><Flag size={10} /> {task.board_priority.toUpperCase()}</span>
              {/if}
              <small>#{task.channel_name}</small>
              <time>{formatStamp(task.updated_at)}</time>
            </div>
            <p class="inbox-excerpt">{task.content.slice(0, 180)}</p>
          </button>
        {:else}
          <div class="feed-status">
            <CheckSquare size={16} />
            <span>暂无指派给你的看板任务</span>
          </div>
        {/each}
      </div>
    {/if}
  {:else if filter === 'reminders'}
    {#if remindersLoading && !reminders.length}
      <div class="feed-status"><span class="spinner"></span> 载入待触发闹钟…</div>
    {:else}
      <div class="inbox-list">
        {#each reminders as rem (rem.id)}
          <div class="inbox-card reminder-card">
            <button type="button" class="reminder-jump" onclick={() => void workspace.jumpToMessage(rem.channel_id, rem.message_id)}>
              <div class="inbox-card-head">
                <span class="inbox-kind"><BellRing size={12} /> {formatStamp(rem.remind_at)}</span>
                <small>#{rem.channel_name}</small>
              </div>
              <p class="inbox-excerpt">{rem.note ? `${rem.note} · ` : ''}{rem.excerpt}</p>
            </button>
            <button type="button" class="icon-button" title="取消提醒" aria-label="取消提醒" onclick={() => void cancelReminder(rem.id)}>
              <Trash2 size={13} />
            </button>
          </div>
        {:else}
          <div class="feed-status">
            <BellRing size={16} />
            <span>暂无待触发的消息提醒（右键消息可设置）</span>
          </div>
        {/each}
      </div>
    {/if}
  {:else if workspace.inboxLoading && !items.length}
    <div class="feed-status"><span class="spinner"></span> 载入收件箱…</div>
  {:else}
    <div class="inbox-list">
      {#each items as item (item.id)}
        <button type="button" class="inbox-card" class:unread={!item.read_at} onclick={() => void jump(item)}>
          <div class="inbox-card-head">
            <span class="inbox-kind">
              {#if item.kind === 'mention'}<AtSign size={12} /> 提及
              {:else if item.kind === 'approval'}<ShieldAlert size={12} /> 审批
              {:else if item.kind === 'task'}<CheckSquare size={12} /> 任务
              {:else if item.kind === 'reminder'}<BellRing size={12} /> 提醒
              {:else if item.kind === 'thread'}<MessageSquare size={12} /> Thread
              {:else}<CornerUpLeft size={12} /> 回复{/if}
            </span>
            <strong>{item.actor_name}</strong>
            <small>#{item.channel_name}</small>
            <time>{formatStamp(item.created_at)}</time>
          </div>
          <p class="inbox-excerpt">{item.excerpt}</p>
        </button>
      {:else}
        {#if !workspace.inbox.length}
          <EmptyState icon={Inbox} title="全部处理完了" description="新的 @提及 和回复会出现在这里" />
        {:else}
          <p class="feed-status">该分类暂无消息</p>
        {/if}
      {/each}
    </div>
  {/if}
</div>
