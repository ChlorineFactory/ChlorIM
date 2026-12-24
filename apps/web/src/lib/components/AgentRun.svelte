<script lang="ts">
  import { Brain, Check, ChevronDown, Clock, RotateCcw, Square, Wrench, X } from 'lucide-svelte'
  import PiSteering from './PiSteering.svelte'
  import type { Message } from '@chiorim/shared'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { message, workspace }: { message: Message; workspace: Workspace } = $props()
  const streaming = $derived(message.status === 'streaming')
  const queued = $derived(message.status === 'queued')
  const interrupted = $derived(message.status === 'aborted' || message.status === 'error')
  const steering = $derived(message.blocks.find(block => block.type === 'steering'))
  const showSteering = $derived(steering || workspace.drafts.steering.has(message.id))
  const tools = $derived(message.blocks.filter(block => block.type === 'tool_call'))
  const thinking = $derived(message.blocks.filter(block => block.type === 'thinking'))
  const running = $derived(tools.filter(tool => tool.status === 'running'))
  const failed = $derived(tools.filter(tool => tool.status === 'error').length)
  const waiting = $derived(message.blocks.find(block => block.type === 'prompt' && !block.resolved_value))
  const expandable = $derived(Boolean(tools.length || thinking.length))
  const author = $derived(workspace.directory[message.author_id] ?? message.author)
  let expanded = $state(false)
  let busy = $state(false)
  let now = $state(Date.now())
  const seconds = $derived(Math.max(0, Math.floor((now - message.created_at) / 1000)))
  const phase = $derived.by(() => {
    if (queued) return workspace.presence[message.author_id]?.online ? '排队中，等待上一项任务结束' : '设备离线，等待上线后执行'
    if (streaming) {
      if (waiting?.type === 'prompt') return waiting.responder_id === workspace.user?.id ? '等待你的确认' : '等待发起人确认'
      const current = running.at(-1)
      if (current) return '正在调用 ' + current.name + (running.length > 1 ? ' 等 ' + running.length + ' 项' : '')
      if (thinking.length && !message.content && !tools.length) return '正在思考'
      return '正在生成'
    }
    if (interrupted) return message.status === 'error' ? '生成失败' : '已停止'
    if (showSteering && !expandable) return '执行记录'
    return tools.length ? '执行记录' : '思考过程'
  })

  $effect(() => {
    if (!streaming) return
    now = Date.now()
    const timer = setInterval(() => { now = Date.now() }, 1000)
    return () => clearInterval(timer)
  })

  async function control() {
    if (busy) return
    busy = true
    try {
      if (interrupted) await workspace.regenerate(message.id)
      else await workspace.abort(message.id)
    } catch (error) { workspace.report(error) }
    finally { busy = false }
  }
</script>

{#if streaming || queued || interrupted || expandable || showSteering}
  <section class="agent-run" class:active={streaming || queued} class:following={streaming && !expanded} aria-label="Agent 执行状态">
    {#snippet summary()}
      {#if queued}<Clock size={14} />
      {:else if streaming}<span class="spinner"></span>
      {:else if interrupted}<X size={14} />
      {:else if tools.length}<Wrench size={13} />
      {:else}<Brain size={14} />{/if}
      <span class="phase" title={phase}>{phase}</span>
      {#if tools.length}<span>{tools.length} 次调用</span>{/if}
      {#if failed}<span class="danger-text">{failed} 失败</span>{/if}
      {#if streaming}<span class="elapsed">{seconds >= 60 ? Math.floor(seconds / 60) + '分' : ''}{seconds % 60}秒</span>{/if}
    {/snippet}
    <div class="run-header" class:danger-text={message.status === 'error'}>
      {#if expandable}
        <button type="button" class="run-summary" aria-expanded={expanded} onclick={() => { expanded = !expanded }}>
          {@render summary()}<ChevronDown size={13} />
        </button>
      {:else}
        <div class="run-summary" role="status">{@render summary()}</div>
      {/if}
      {#if streaming || queued || (interrupted && author.kind === 'bot' && !author.disabled && workspace.hasPerm('send_messages') && workspace.hasPerm('trigger_bots'))}
        <button type="button" class="control" disabled={busy} onclick={control}>
          {#if queued}<X size={13} /> 取消排队
          {:else if streaming}<Square size={11} /> 停止
          {:else}<RotateCcw size={13} /> 重试{/if}
        </button>
      {/if}
    </div>
    {#if showSteering}<PiSteering {workspace} block={steering} messageId={message.id} {streaming} />{/if}
    {#if interrupted && message.error_message}<p class="reason">{message.error_message}</p>{/if}
    {#if expanded && expandable}
      <div class="run-steps">
        {#if thinking.length}
          <details open={!tools.length}>
            <summary><Brain size={14} /> 思考过程 <ChevronDown size={13} /></summary>
            <pre>{thinking.map(block => block.text).join('\n')}</pre>
          </details>
        {/if}
        {#each tools as tool, index (tool.id)}
          <details>
            <summary>
              <span>{index + 1}.</span> <code>{tool.name}</code>
              {#if tool.status === 'error'}<span class="danger-text">失败</span>
              {:else if tool.status === 'done'}<span class="done"><Check size={13} />完成</span>
              {:else if streaming}<span>运行中</span>
              {:else}<span>未完成</span>{/if}
              <ChevronDown size={13} />
            </summary>
            {#each [['输入', tool.input], ['输出', tool.output]] as [label, value]}
              {#if value !== undefined}
                <small>{label}</small><pre>{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre>
              {/if}
            {/each}
            {#if tool.input === undefined && tool.output === undefined}<small>暂无工具详情</small>{/if}
          </details>
        {/each}
      </div>
    {/if}
  </section>
{/if}

<style>
  .agent-run { margin-block: 3px 6px; width: min(100%, 660px); color: var(--muted); font-size: 12px; }
  .following { position: sticky; top: 0; z-index: 1; }
  .run-header, .run-summary, .control, summary, .done { display: flex; align-items: center; gap: 6px; }
  .run-header { flex-wrap: wrap; border-radius: 8px; }
  .active .run-header { background: var(--card); color: var(--accent-text); padding-inline: 8px 4px; }
  .active .run-summary { flex: 1 1 96px; }
  .run-summary { min-width: 0; min-height: 28px; flex-wrap: wrap; text-align: start; gap: 3px 7px; }
  .phase, code { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text); font-weight: 550; }
  .active .phase, .danger-text .phase { color: inherit; }
  .elapsed { font-variant-numeric: tabular-nums; color: var(--muted); }
  .spinner { width: 12px; height: 12px; }
  button.run-summary:hover .phase, summary:hover { color: var(--accent-text); }
  .control { margin-left: auto; min-height: 32px; padding-inline: 8px; border-radius: 6px; color: var(--text); }
  .control:hover { color: var(--red-text); background: var(--hover); }
  .reason { white-space: pre-wrap; max-height: 140px; overflow: auto; }
  .run-steps { padding-left: 10px; border-left: 2px solid var(--stroke-strong); max-height: min(42dvh, 420px); overflow: auto; }
  summary { min-height: 32px; cursor: pointer; list-style: none; }
  summary::-webkit-details-marker { display: none; }
  [aria-expanded=true] :global(svg:last-child), details[open] summary :global(svg:last-child) { transform: rotate(180deg); }
  code { margin-right: auto; }
  .done { color: var(--green-text); gap: 2px; }
  pre { background: var(--rail); padding: 8px; margin-block: 3px 6px; border-radius: 6px; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--body); }
  @media (hover: none), (max-width: 680px) {
    .control, .run-summary, summary { min-height: 40px; }
  }
</style>
