<script lang="ts">
  import {
    Bookmark, Brain, Check, CheckCheck, CheckCircle2, ChevronDown, Circle, Clock, Code2, CornerUpLeft, ExternalLink, Forward, GitFork, HelpCircle, History, Layers, MessageSquare,
    MoreHorizontal, Pencil, Pin, PinOff, Quote, RotateCcw, Send, ShieldAlert, SmilePlus, Square, Trash2, Webhook, Wrench, X,
  } from 'lucide-svelte'
  import type { Attachment as FileAttachment, Message, MessageEdit, User } from '@chiorim/shared'
  import { messagePatchSchema, messageSchema } from '@chiorim/shared'
  import Avatar from './Avatar.svelte'
  import Attachment from './Attachment.svelte'
  import EmojiPicker from './EmojiPicker.svelte'
  import Markdown from './Markdown.svelte'
  import MessageContextMenu from './MessageContextMenu.svelte'
  import PollCard from './PollCard.svelte'
  import { api, copyText, createReminder, errorText, listMessageEdits, remove, respondPrompt } from '$lib/api'
  import { extractMessageArtifacts } from '$lib/artifacts'
  import { formatStamp, formatTime, imageMime } from '$lib/format'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { message, group = false, workspace, threadRoot = false, isBoard = false, preview }: {
    message: Message
    group?: boolean
    workspace: Workspace
    threadRoot?: boolean
    isBoard?: boolean
    preview: (file: FileAttachment) => void
  } = $props()

  const author: User = $derived(workspace.directory[message.author_id] ?? message.author)
  const isWebhook = $derived(Boolean(message.webhook_name))
  const displayName = $derived(message.webhook_name ?? author.display_name)
  const isOwn = $derived(workspace.user?.id === message.author_id && !isWebhook)
  const roleColor = $derived(!isWebhook ? workspace.memberRoleColor(message.author_id) : null)
  const canEdit = $derived(workspace.user?.id === message.author_id || workspace.user?.is_admin || workspace.hasPerm('manage_messages'))
  const canPin = $derived(workspace.user?.is_admin || workspace.user?.id === workspace.active?.created_by || workspace.hasPerm('manage_messages'))
  const isBotMsg = $derived(author.kind === 'bot' && !isWebhook)
  const pinned = $derived(
    workspace.active?.pinned_message_id === message.id || workspace.pins.some(item => item.id === message.id),
  )
  const bookmarked = $derived(workspace.bookmarkIds.has(message.id))
  const highlighted = $derived(workspace.highlightedId === message.id)
  const thinking = $derived(message.blocks.filter(block => block.type === 'thinking').map(block => block.text).join('\n'))
  const toolCalls = $derived(message.blocks.filter(block => block.type === 'tool_call'))
  const runningTool = $derived([...toolCalls].reverse().find(block => block.status === 'running'))
  const failedToolCount = $derived(toolCalls.filter(block => block.status === 'error').length)
  const promptBlocks = $derived(message.blocks.filter(block => block.type === 'prompt'))
  const forwardBlocks = $derived(message.blocks.filter(block => block.type === 'forward'))
  const linkPreviewBlocks = $derived(message.blocks.filter(block => block.type === 'link_preview'))
  const pollBlocks = $derived(message.blocks.filter(block => block.type === 'poll'))
  const codeQuoteBlocks = $derived(message.blocks.filter(block => block.type === 'code_quote'))
  const stickerBlocks = $derived(message.blocks.filter(block => block.type === 'sticker'))
  const allAttachments = $derived(message.blocks.filter(block => block.type === 'attachment'))
  const imageAttachments = $derived(allAttachments.filter(file => imageMime(file.mime)))
  const otherAttachments = $derived(allAttachments.filter(file => !imageMime(file.mime)))
  const hasFiles = $derived(allAttachments.length > 0 || stickerBlocks.length > 0 || codeQuoteBlocks.length > 0)
  const artifacts = $derived(message.status === 'done' ? extractMessageArtifacts(message) : [])
  const readByUsers = $derived.by(() => {
    if (!isOwn || message.thread_root_id || message.status !== 'done') return []
    const recs = workspace.reads[message.channel_id] ?? []
    return recs
      .filter(r => r.user_id !== message.author_id && r.last_read_message_id && r.last_read_message_id >= message.id)
      .map(r => workspace.directory[r.user_id])
      .filter((u): u is NonNullable<typeof u> => Boolean(u && u.kind === 'human'))
  })

  let editing = $state(false)
  let emojiOpen = $state(false)
  let mobileActions = $state(false)
  let readsOpen = $state(false)
  let editsOpen = $state(false)
  let editsLoading = $state(false)
  let editHistory = $state<MessageEdit[]>([])
  let ctxMenu = $state<{ x: number; y: number } | null>(null)
  let content = $state('')
  let customReplies = $state<Record<string, string>>({})
  let busy = $state(false)
  let error = $state('')

  function openContext(event: MouseEvent) {
    if (editing) return
    event.preventDefault()
    ctxMenu = { x: event.clientX, y: event.clientY }
  }

  async function toggleEditHistory() {
    editsOpen = !editsOpen
    if (editsOpen && !editHistory.length) {
      editsLoading = true
      try { editHistory = await listMessageEdits(message.id) }
      catch { editHistory = [] }
      finally { editsLoading = false }
    }
  }

  function handleMentionClick(username: string, event: MouseEvent) {
    const member = Object.values(workspace.directory).find(m => m.username.toLowerCase() === username.toLowerCase())
    if (member) workspace.openUserPopover(member.id, event)
  }

  async function scheduleReminder(kind: 'remind_20m' | 'remind_1h' | 'remind_9am') {
    const now = Date.now()
    let remindAt = now + 20 * 60_000
    let label = '20 分钟后'
    if (kind === 'remind_1h') { remindAt = now + 60 * 60_000; label = '1 小时后' }
    else if (kind === 'remind_9am') {
      const tomorrow = new Date()
      tomorrow.setDate(tomorrow.getDate() + 1)
      tomorrow.setHours(9, 0, 0, 0)
      remindAt = tomorrow.getTime()
      label = '明早 09:00'
    }
    await action(async () => {
      await createReminder({ message_id: message.id, remind_at: remindAt })
      workspace.toast(`已设定闹钟：将在 ${label} 提醒你查看此消息`, 'success')
    })
  }

  function handleContextAction(kind: 'reply' | 'thread' | 'forward' | 'select' | 'copy' | 'bookmark' | 'pin' | 'fork' | 'edit' | 'delete' | 'remind_20m' | 'remind_1h' | 'remind_9am') {
    if (kind === 'reply') workspace.setReply(message.channel_id, message.thread_root_id, message)
    else if (kind === 'thread') workspace.openThread(message.id)
    else if (kind === 'forward') workspace.openForward([message.id])
    else if (kind === 'select') workspace.toggleSelectMode(message.id)
    else if (kind === 'copy') void copyText(message.content).then(() => workspace.toast('已复制消息文本', 'success'))
    else if (kind === 'bookmark') void action(() => workspace.toggleBookmark(message))
    else if (kind === 'pin') void togglePin()
    else if (kind === 'fork') void action(() => workspace.forkFromMessage(message.id))
    else if (kind === 'edit') beginEdit()
    else if (kind === 'delete') void deleteMessage()
    else if (kind === 'remind_20m' || kind === 'remind_1h' || kind === 'remind_9am') void scheduleReminder(kind)
  }

  function answerPrompt(promptId: string, value: string, label?: string) {
    const trimmed = value.trim()
    if (!trimmed) return
    return action(async () => {
      const updated = await respondPrompt(message.id, { prompt_id: promptId, value: trimmed, label })
      workspace.applyMessage(updated)
      customReplies = { ...customReplies, [promptId]: '' }
    })
  }

  function beginEdit() { mobileActions = false; content = message.content; error = ''; editing = true }

  async function action(task: () => Promise<unknown>) {
    busy = true
    error = ''
    try { await task() } catch (failure) { error = errorText(failure) } finally { busy = false }
  }

  function edit() {
    return action(async () => {
      const patch = messagePatchSchema.parse({ content })
      const row = await api(`/messages/${message.id}`, messageSchema, 'PATCH', patch)
      workspace.applyMessage(row)
      editing = false
    })
  }

  async function deleteMessage() {
    const ok = await workspace.confirm({
      title: '删除消息',
      description: message.reply_count ? '确定删除这条消息及其全部 Thread 回复吗？此操作无法撤销。' : '确定删除这条消息吗？',
      confirmLabel: '删除',
      danger: true,
    })
    if (!ok) return
    const recallableText = isOwn && !hasFiles && message.content.trim() && Date.now() - message.created_at <= 120_000
      ? message.content : null
    await action(async () => {
      await remove(`/messages/${message.id}`)
      if (recallableText) {
        workspace.recalledDraft = {
          channelId: message.channel_id,
          threadId: message.thread_root_id,
          text: recallableText,
          at: Date.now(),
        }
      }
      if (workspace.connection !== 'connected') {
        await workspace.loadFeed(message.channel_id, message.thread_root_id, 'sync')
        if (message.thread_root_id) await workspace.loadDetail(message.thread_root_id, true)
        else if (workspace.threadId === message.id) workspace.closeThread()
      }
    })
  }

  function togglePin() {
    return action(async () => {
      if (pinned) await workspace.unpinMessage(message.channel_id, message.id)
      else await workspace.pinMessage(message.channel_id, message.id)
    })
  }

  function react(emoji: string) {
    emojiOpen = false
    mobileActions = false
    return action(() => workspace.react(message.id, emoji))
  }
</script>

<article class="message-row" data-message-id={message.id} class:grouped={group} class:thread-root={threadRoot}
  class:highlighted class:actions-open={mobileActions} class:is-own={isOwn} class:is-selected={workspace.selectedIds.includes(message.id)}
  oncontextmenu={openContext}>
  {#if workspace.selecting && !threadRoot}
    <label class="msg-select-box">
      <input type="checkbox" checked={workspace.selectedIds.includes(message.id)}
        onchange={() => workspace.toggleSelectMessage(message.id)} />
    </label>
  {/if}
  <div class="message-gutter">
    {#if !group}
      <button type="button" class="avatar-trigger" onclick={(e) => { if (!isWebhook) workspace.openUserPopover(author.id, e) }}>
        <Avatar user={author} size={34} />
      </button>
    {:else}
      <time class="group-time" datetime={new Date(message.created_at).toISOString()} title={formatStamp(message.created_at)}>{formatTime(message.created_at)}</time>
      {#if !editing}
        <button type="button" class="icon-button mobile-action-toggle grouped-toggle" class:active-icon={mobileActions}
          aria-label="消息操作" title="更多操作" onclick={() => { mobileActions = !mobileActions }}>
          <MoreHorizontal size={14} />
        </button>
      {/if}
    {/if}
  </div>

  <div class="message-body">
    {#if message.reply_to}
      <button type="button" class="quote-banner" onclick={() => void workspace.jumpToMessage(message.channel_id, message.reply_to!.id, message.thread_root_id)}>
        <Quote size={12} />
        <strong>{message.reply_to.author_name}</strong>
        <span>{message.reply_to.content || '查看原消息'}</span>
      </button>
    {/if}

    {#if !group}
      <header class="message-byline">
        <button type="button" class="author-trigger" style={roleColor ? `color:${roleColor}` : ''}
          onclick={(e) => { if (!isWebhook) workspace.openUserPopover(author.id, e) }}>{displayName}</button>
        {#if isWebhook}
          <span class="bot-tag webhook-tag"><Webhook size={10} /> WEBHOOK</span>
        {:else if author.kind === 'bot'}
          <span class="bot-tag">BOT</span>
        {/if}
        {#if author.disabled}
          <span class="archived-tag">已停用</span>
        {/if}
        <time datetime={new Date(message.created_at).toISOString()} title={formatStamp(message.created_at)}>{formatTime(message.created_at)}</time>
        {#if (message.edit_count > 0 || (message.updated_at > message.created_at + 1000 && !isBotMsg)) && message.status === 'done'}
          <button type="button" class="edited-tag-btn" title="查看编辑历史" onclick={() => void toggleEditHistory()}>
            <History size={11} /> (已编辑{message.edit_count > 1 ? ` ${message.edit_count}` : ''})
          </button>
        {/if}
        {#if pinned}<Pin size={12} class="pin-indicator" />{/if}
        {#if message.forked_from_message_id}<span class="bot-tag fork-tag"><GitFork size={10} /> 分支</span>{/if}
        {#if isBoard && !message.thread_root_id && message.board_status}
          <button type="button" class="board-chip" class:done={message.board_status === 'done'}
            onclick={() => action(() => workspace.setBoardStatus(message, message.board_status === 'done' ? 'open' : 'done'))}>
            {#if message.board_status === 'done'}<CheckCircle2 size={12} /> 已处理{:else}<Circle size={12} /> 待处理{/if}
          </button>
        {/if}
        {#if !editing}
          <button type="button" class="icon-button mobile-action-toggle" class:active-icon={mobileActions}
            aria-label="消息操作" title="更多操作" onclick={() => { mobileActions = !mobileActions }}>
            <MoreHorizontal size={15} />
          </button>
        {/if}
      </header>
    {/if}

    {#if thinking}
      <details class="thinking">
        <summary><Brain size={14} /> 思考过程 {#if message.status === 'streaming'}<span class="thinking-pulse"></span>{/if}<ChevronDown size={13} /></summary>
        <div>{thinking}</div>
      </details>
    {/if}

    {#if toolCalls.length}
      <details class="tool-group">
        <summary>
          <Wrench size={13} />
          {#if runningTool}
            <span class="spinner"></span>
            <span class="tool-group-title">正在执行工具（{toolCalls.length} 项 · <code>{runningTool.name}</code>）</span>
          {:else}
            <span class="tool-group-title">
              工具调用（{toolCalls.length} 项{#if failedToolCount} · <span class="danger-text">{failedToolCount} 失败</span>{:else} · 已完成{/if}）
            </span>
          {/if}
          <ChevronDown size={13} />
        </summary>
        <div class="tool-group-body">
          {#each toolCalls as block (block.id)}
            <details class="tool-block">
              <summary>
                <Wrench size={12} />
                <code>{block.name}</code>
                <span class="tool-state" class:done={block.status === 'done'} class:failed={block.status === 'error'}>
                  {#if block.status === 'running'}<span class="spinner"></span> 运行中
                  {:else if block.status === 'done'}<Check size={12} /> 完成
                  {:else}<X size={12} /> 失败{/if}
                </span>
                <ChevronDown size={12} />
              </summary>
              <div class="tool-payload">
                {#if block.input !== undefined}<span>输入</span><pre>{typeof block.input === 'string' ? block.input : JSON.stringify(block.input, null, 2)}</pre>{/if}
                {#if block.output !== undefined}<span>输出</span><pre>{typeof block.output === 'string' ? block.output : JSON.stringify(block.output, null, 2)}</pre>{/if}
                {#if block.input === undefined && block.output === undefined}<span>暂无工具详情</span>{/if}
              </div>
            </details>
          {/each}
        </div>
      </details>
    {/if}

    {#each promptBlocks as prompt (prompt.id)}
      <section class="prompt-card" class:approval={prompt.kind === 'approval'} class:resolved={Boolean(prompt.resolved_value)}>
        <div class="prompt-card-head">
          {#if prompt.kind === 'approval'}<ShieldAlert size={15} />{:else}<HelpCircle size={15} />{/if}
          <strong>{prompt.title}</strong>
        </div>
        {#if prompt.description}
          <pre class="prompt-desc">{prompt.description}</pre>
        {/if}
        {#if prompt.resolved_value}
          <div class="prompt-resolved">
            <Check size={13} />
            <span>已回复：<strong>{prompt.resolved_label ?? prompt.resolved_value}</strong>{#if prompt.resolved_by} · {prompt.resolved_by}{/if}</span>
          </div>
        {:else}
          <div class="prompt-options">
            {#each prompt.options as opt (opt.value + opt.label)}
              <button type="button"
                class="button compact"
                class:primary={opt.style === 'primary'}
                class:danger={opt.style === 'danger'}
                class:quiet={!opt.style || opt.style === 'default'}
                disabled={busy || message.status !== 'streaming'}
                onclick={() => void answerPrompt(prompt.id, opt.value, opt.label)}>
                {opt.label}
              </button>
            {/each}
          </div>
          {#if prompt.allow_custom && message.status === 'streaming'}
            <form class="prompt-custom-row" onsubmit={(e) => { e.preventDefault(); void answerPrompt(prompt.id, customReplies[prompt.id] ?? '') }}>
              <input value={customReplies[prompt.id] ?? ''}
                oninput={(e) => { customReplies = { ...customReplies, [prompt.id]: e.currentTarget.value } }}
                placeholder="或输入自定义回答…" maxlength={4000} disabled={busy} />
              <button type="submit" class="button primary compact" disabled={busy || !(customReplies[prompt.id] ?? '').trim()}>
                <Send size={12} /> 发送
              </button>
            </form>
          {/if}
        {/if}
      </section>
    {/each}

    {#if editing}
      <form class="inline-edit" onsubmit={(event) => { event.preventDefault(); void edit() }}>
        <textarea aria-label="编辑消息" bind:value={content} rows="3" maxlength={60000}></textarea>
        <div class="row-actions">
          <button type="button" class="button quiet" onclick={() => { editing = false; error = '' }}>取消</button>
          <button type="submit" class="button primary" disabled={busy || (!content.trim() && !hasFiles)}>保存</button>
        </div>
      </form>
    {:else if message.content}
      <Markdown content={message.content} onMentionClick={handleMentionClick} />
      {#if editsOpen}
        <div class="edit-history-box">
          <div class="edit-history-head">
            <strong>编辑历史</strong>
            <button type="button" class="icon-button" onclick={() => { editsOpen = false }}><X size={13} /></button>
          </div>
          {#if editsLoading}
            <p class="hint-text">加载中…</p>
          {:else if !editHistory.length}
            <p class="hint-text">暂无历史快照记录</p>
          {:else}
            {#each editHistory as item (item.id)}
              <div class="edit-history-item">
                <small>{item.editor_name} · {formatStamp(item.edited_at)}</small>
                <p>{item.previous_content}</p>
              </div>
            {/each}
          {/if}
        </div>
      {/if}
      {#if artifacts.length}
        <div class="artifact-chips">
          {#each artifacts as art (art.id)}
            <button type="button" class="artifact-chip" onclick={() => workspace.openArtifact(art.id)}>
              <Layers size={12} />
              <span>画布预览 · {art.title}</span>
            </button>
          {/each}
        </div>
      {/if}
    {/if}

    {#if forwardBlocks.length}
      {#each forwardBlocks as fwd, idx (idx)}
        <details class="forward-card" open={fwd.items.length === 1}>
          <summary><Forward size={13} /> <strong>{fwd.title}</strong></summary>
          <div class="forward-card-items">
            {#each fwd.items as fi (fi.message_id)}
              <div class="forward-item">
                <div class="forward-item-head">
                  <strong>{fi.author_name}</strong>
                  <small>{formatStamp(fi.created_at)}</small>
                </div>
                <p>{fi.content}</p>
              </div>
            {/each}
          </div>
        </details>
      {/each}
    {/if}

    {#if codeQuoteBlocks.length}
      <div class="code-quote-list">
        {#each codeQuoteBlocks as cq, idx (idx)}
          <div class="code-quote-card">
            <div class="code-quote-head">
              <Code2 size={13} />
              <span class="code-quote-path">{cq.rel_path}#L{cq.start_line}{cq.end_line > cq.start_line ? `-L${cq.end_line}` : ''}</span>
              <button type="button" class="btn-secondary btn-xs" onclick={() => workspace.jumpToCode(cq.rel_path, cq.start_line, cq.end_line)}>
                跳转源码
              </button>
            </div>
            <pre class="code-quote-body"><code>{cq.snippet}</code></pre>
          </div>
        {/each}
      </div>
    {/if}

    {#if stickerBlocks.length}
      <div class="sticker-row">
        {#each stickerBlocks as st (st.sticker_id)}
          <img class="msg-sticker" src={st.url} alt={st.name} title={st.name} loading="lazy" />
        {/each}
      </div>
    {/if}

    {#if pollBlocks.length}
      {#each pollBlocks as poll (poll.poll_id)}
        <PollCard {workspace} block={poll} authorId={message.author_id} canManage={canPin} />
      {/each}
    {/if}

    {#if linkPreviewBlocks.length}
      <div class="link-preview-list">
        {#each linkPreviewBlocks as lp (lp.url)}
          <a class="link-preview-card" href={lp.url} target="_blank" rel="noopener noreferrer">
            <div class="link-preview-body">
              <div class="link-preview-site"><ExternalLink size={11} /> {lp.site_name}</div>
              <strong>{lp.title}</strong>
              {#if lp.description}<p>{lp.description}</p>{/if}
            </div>
            {#if lp.image_url}
              <img class="link-preview-img" src={lp.image_url} alt={lp.title} loading="lazy" />
            {/if}
          </a>
        {/each}
      </div>
    {/if}

    {#if imageAttachments.length}
      <div class="image-grid" class:single={imageAttachments.length === 1} class:two={imageAttachments.length === 2}
        class:four={imageAttachments.length === 4} class:multi={imageAttachments.length >= 3 && imageAttachments.length !== 4}>
        {#each imageAttachments as img, idx (img.url)}
          <button type="button" class="image-grid-cell" title={img.name}
            onclick={() => workspace.openLightbox(imageAttachments, idx)}>
            <img src={img.url} alt={img.name} loading="lazy" />
          </button>
        {/each}
      </div>
    {/if}

    {#if otherAttachments.length}
      <div class="attachments">
        {#each otherAttachments as file (file.url)}
          <Attachment {file} {preview} />
        {/each}
      </div>
    {/if}

    {#if message.status === 'queued'}
      <div class="stream-state queued-state" role="status">
        <Clock size={12} />
        <span>设备离线，已加入待执行队列（上线后自动运行）</span>
        <button class="button quiet stop-button" type="button" disabled={busy}
          onclick={() => action(() => workspace.abort(message.id))}><X size={11} /> 取消排队</button>
      </div>
    {:else if message.status === 'streaming'}
      <div class="stream-state">
        <span class="stream-caret"></span>
        <span>正在生成</span>
        <button class="button quiet stop-button" type="button" disabled={busy}
          onclick={() => action(() => workspace.abort(message.id))}><Square size={11} /> 停止生成</button>
      </div>
    {:else if message.status === 'aborted'}
      <div class="message-status">
        <span>生成已停止{message.error_message ? ` · ${message.error_message}` : ''}</span>
        {#if isBotMsg && !author.disabled}
          <button class="button quiet" type="button" disabled={busy} onclick={() => action(() => workspace.regenerate(message.id))}>
            <RotateCcw size={12} /> 重新生成
          </button>
        {/if}
      </div>
    {:else if message.status === 'error'}
      <div class="message-status danger" role="status">
        <span>生成失败{message.error_message ? ` · ${message.error_message}` : ''}</span>
        {#if isBotMsg && !author.disabled}
          <button class="button quiet" type="button" disabled={busy} onclick={() => action(() => workspace.regenerate(message.id))}>
            <RotateCcw size={12} /> 重试
          </button>
        {/if}
      </div>
    {/if}

    {#if message.reactions.length}
      <div class="reaction-row">
        {#each message.reactions as item (item.emoji)}
          {@const mine = Boolean(workspace.user && item.user_ids.includes(workspace.user.id))}
          <button type="button" class="reaction-pill" class:mine onclick={() => void react(item.emoji)}
            title={item.user_ids.map(id => workspace.directory[id]?.display_name ?? id).join('、')}>
            <span>{item.emoji}</span>
            <small>{item.count}</small>
          </button>
        {/each}
        <button type="button" class="reaction-pill add-react" aria-label="添加表情回应" onclick={() => { emojiOpen = !emojiOpen }}>
          <SmilePlus size={13} />
        </button>
      </div>
    {/if}

    {#if emojiOpen}
      <div class="reaction-picker-wrap">
        <EmojiPicker {workspace} mode="reaction" onSelectEmoji={(e) => void react(e)} onClose={() => { emojiOpen = false }} />
      </div>
    {/if}

    {#if error}<p class="form-error" role="alert">{error}</p>{/if}

    {#if !threadRoot && message.reply_count}
      <button class="reply-link" type="button" onclick={() => workspace.openThread(message.id)}>
        <MessageSquare size={13} /> {message.reply_count} 条回复 <span aria-hidden="true">→</span>
      </button>
    {/if}

    {#if isOwn && !threadRoot && message.status === 'done' && !message.thread_root_id}
      <div class="read-receipt-row">
        {#if workspace.active?.type === 'dm'}
          <span class="read-receipt" class:read={readByUsers.length > 0}>
            {#if readByUsers.length > 0}<CheckCheck size={12} /> 已读{:else}<Check size={12} /> 已送达{/if}
          </span>
        {:else if readByUsers.length > 0}
          <button type="button" class="read-receipt read" onclick={() => { readsOpen = !readsOpen }}>
            <CheckCheck size={12} /> {readByUsers.length} 人已读
          </button>
          {#if readsOpen}
            <div class="read-receipt-pop">
              已读：{readByUsers.map(u => u.display_name).join('、')}
            </div>
          {/if}
        {/if}
      </div>
    {/if}
  </div>

  {#if !editing}
    <div class="message-actions" class:mobile-open={mobileActions}>
      <button class="icon-button quick-emoji" type="button" title="👍" onclick={() => void react('👍')}>👍</button>
      <button class="icon-button" type="button" title="添加回应" aria-label="添加回应" onclick={() => { emojiOpen = !emojiOpen; mobileActions = false }}>
        <SmilePlus size={14} />
      </button>
      <button class="icon-button" type="button" title="引用回复" aria-label="引用回复"
        onclick={() => { mobileActions = false; workspace.setReply(message.channel_id, message.thread_root_id, message) }}>
        <Quote size={14} />
      </button>
      <button class="icon-button" type="button" title="转发消息" aria-label="转发消息"
        onclick={() => { mobileActions = false; workspace.openForward([message.id]) }}>
        <Forward size={14} />
      </button>
      {#if !message.thread_root_id && !threadRoot}
        <button class="icon-button" type="button" title="回复进 Thread" aria-label="回复进 Thread"
          onclick={() => { mobileActions = false; workspace.openThread(message.id) }}>
          <CornerUpLeft size={14} />
        </button>
      {/if}
      <button class="icon-button" type="button" title="从此消息分叉新分支" aria-label="从此消息分叉"
        onclick={() => { mobileActions = false; void action(() => workspace.forkFromMessage(message.id)) }}>
        <GitFork size={14} />
      </button>
      <button class="icon-button" class:bookmarked type="button" title={bookmarked ? '取消收藏' : '收藏消息'} aria-label={bookmarked ? '取消收藏' : '收藏消息'}
        onclick={() => { mobileActions = false; void action(() => workspace.toggleBookmark(message)) }}>
        <Bookmark size={14} />
      </button>
      {#if isBotMsg && message.status !== 'streaming' && !author.disabled}
        <button class="icon-button" type="button" title="重新生成" aria-label="重新生成"
          onclick={() => { mobileActions = false; void action(() => workspace.regenerate(message.id)) }}>
          <RotateCcw size={14} />
        </button>
      {/if}
      {#if canEdit && message.status !== 'streaming'}
        <button class="icon-button" type="button" title="编辑消息" aria-label="编辑消息" onclick={beginEdit}>
          <Pencil size={14} />
        </button>
      {/if}
      {#if canPin}
        <button class="icon-button" type="button" title={pinned ? '取消置顶' : '置顶消息'} aria-label={pinned ? '取消置顶' : '置顶消息'}
          onclick={() => { mobileActions = false; void togglePin() }}>
          {#if pinned}<PinOff size={14} />{:else}<Pin size={14} />{/if}
        </button>
      {/if}
      {#if canEdit}
        <button class="icon-button danger-on-hover" type="button" title="删除消息" aria-label="删除消息"
          onclick={() => { mobileActions = false; void deleteMessage() }}>
          <Trash2 size={14} />
        </button>
      {/if}
    </div>
  {/if}
</article>

{#if ctxMenu}
  <MessageContextMenu x={ctxMenu.x} y={ctxMenu.y} {message} {canEdit} {canPin} {bookmarked} {pinned}
    close={() => { ctxMenu = null }} onAction={handleContextAction} />
{/if}
