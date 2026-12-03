<script lang="ts">
  import { Brain, Check, ChevronDown, Layers, Quote, Scale, Sparkles, Square, Wrench } from 'lucide-svelte'
  import type { Attachment as FileAttachment, Message } from '@chiorim/shared'
  import { errorText, synthesizeCouncil } from '$lib/api'
  import { extractMessageArtifacts } from '$lib/artifacts'
  import { formatTime } from '$lib/format'
  import type { Workspace } from '$lib/stores/workspace.svelte'
  import Avatar from './Avatar.svelte'
  import Markdown from './Markdown.svelte'

  let { messages, groupId, workspace }: {
    messages: Message[]
    groupId: string
    workspace: Workspace
    preview: (file: FileAttachment) => void
  } = $props()

  const bots = $derived(workspace.roomMembers.filter(m => m.kind === 'bot' && !m.disabled))
  let judgeBotId = $state('')
  let busy = $state(false)
  let error = $state('')

  const effectiveJudge = $derived(judgeBotId || bots[0]?.id || '')
  const allDone = $derived(messages.every(m => m.status !== 'streaming' && m.status !== 'queued'))

  function adopt(msg: Message) {
    const author = workspace.directory[msg.author_id] ?? msg.author
    const snippet = `采纳 @${author.username} 的方案：\n> ${msg.content.slice(0, 600).replace(/\n/g, '\n> ')}\n\n`
    workspace.appendDraft(msg.channel_id, msg.thread_root_id, snippet)
    workspace.toast(`已采纳 ${author.display_name} 的方案到输入框`, 'success')
  }

  async function synthesize() {
    if (!effectiveJudge) return
    busy = true
    error = ''
    try {
      await synthesizeCouncil(groupId, effectiveJudge)
      workspace.toast('已发起综合评判', 'success')
    } catch (failure) { error = errorText(failure) }
    finally { busy = false }
  }
</script>

<section class="council-wrap" aria-label="多模型对比评判">
  <header class="council-head">
    <span class="council-title"><Scale size={14} /> 多模型议会对比（{messages.length} 位 Agent）</span>
    {#if allDone && bots.length}
      <div class="council-judge">
        <select bind:value={judgeBotId} aria-label="选择综合评判裁判">
          {#each bots as bot (bot.id)}
            <option value={bot.id}>裁判: @{bot.username}</option>
          {/each}
        </select>
        <button type="button" class="button primary compact" disabled={busy} onclick={() => void synthesize()}>
          <Sparkles size={12} /> 综合评判
        </button>
      </div>
    {/if}
  </header>

  {#if error}<p class="form-error wb-error">{error}</p>{/if}

  <div class="council-grid">
    {#each messages as msg (msg.id)}
      {@const author = workspace.directory[msg.author_id] ?? msg.author}
      {@const thinking = msg.blocks.filter(b => b.type === 'thinking').map(b => b.text).join('\n')}
      {@const tools = msg.blocks.filter(b => b.type === 'tool_call')}
      {@const arts = extractMessageArtifacts(msg)}
      <article class="council-card" data-message-id={msg.id}>
        <div class="council-card-head">
          <Avatar user={author} size={24} />
          <div class="truncate">
            <strong>{author.display_name}</strong>
            <small>@{author.username} · {formatTime(msg.created_at)}</small>
          </div>
          {#if msg.status === 'streaming'}
            <button type="button" class="button quiet compact" onclick={() => void workspace.abort(msg.id)}>
              <Square size={10} /> 停止
            </button>
          {:else if msg.status === 'done'}
            <span class="council-done"><Check size={12} /></span>
          {/if}
        </div>

        <div class="council-card-body">
          {#if thinking}
            <details class="thinking">
              <summary><Brain size={13} /> 思考过程 <ChevronDown size={12} /></summary>
              <div>{thinking}</div>
            </details>
          {/if}
          {#if tools.length}
            <details class="tool-group">
              <summary><Wrench size={12} /> 工具调用（{tools.length} 项）<ChevronDown size={12} /></summary>
              <div class="tool-group-body">
                {#each tools as tool (tool.id)}
                  <div class="council-tool-line"><code>{tool.name}</code> · {tool.status}</div>
                {/each}
              </div>
            </details>
          {/if}
          {#if msg.content}
            <Markdown content={msg.content} />
          {:else if msg.status === 'streaming'}
            <div class="stream-state"><span class="stream-caret"></span> 正在生成…</div>
          {:else if msg.status === 'error'}
            <p class="danger-text">{msg.error_message || '生成失败'}</p>
          {/if}
        </div>

        {#if msg.status === 'done'}
          <footer class="council-card-foot">
            <button type="button" class="button quiet compact" onclick={() => adopt(msg)}>
              <Quote size={12} /> 采纳此方案
            </button>
            {#if arts.length}
              <button type="button" class="button quiet compact" onclick={() => workspace.openArtifact(arts[0].id)}>
                <Layers size={12} /> 画布预览 ({arts.length})
              </button>
            {/if}
          </footer>
        {/if}
      </article>
    {/each}
  </div>
</section>
