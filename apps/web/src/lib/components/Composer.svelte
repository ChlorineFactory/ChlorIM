<script lang="ts">
  import { tick } from 'svelte'
  import { ArrowUp, AtSign, Clock, Lock, Mic, MicOff, Paperclip, Quote, Sparkles, Terminal, X } from 'lucide-svelte'
  import { sendMessageSchema } from '@chiorim/shared'
  import type { Attachment as FileAttachment, Member } from '@chiorim/shared'
  import { errorText, transcribeAudio, upload } from '$lib/api'
  import { formatSize, imageMime } from '$lib/format'
  import { SLASH_COMMANDS } from '$lib/presets'
  import type { SlashCommandItem } from '$lib/presets'
  import { scopeKey } from '$lib/stores/workspace.svelte'
  import type { Workspace } from '$lib/stores/workspace.svelte'
  import Avatar from './Avatar.svelte'

  let { workspace, channel, thread = null, placeholder, preview }: {
    workspace: Workspace; channel: string; thread?: string | null; placeholder: string; preview: (file: FileAttachment) => void
  } = $props()

  const key = $derived(scopeKey(channel, thread))
  const empty = { text: '', attachments: [] as FileAttachment[] }
  const draft = $derived(workspace.drafts.get(key) ?? empty)
  const reply = $derived(workspace.replyingTo[key] ?? null)
  const typers = $derived((workspace.typing[key] ?? []).map(id => workspace.directory[id]?.display_name).filter(Boolean))
  const currentChannel = $derived(workspace.channels.find(c => c.id === channel))
  const canSend = $derived(workspace.hasPerm('send_messages', currentChannel))
  const canAttach = $derived(workspace.hasPerm('attach_files', currentChannel))
  const isArchived = $derived(Boolean(currentChannel?.archived_at))
  const slowModeSec = $derived(currentChannel?.slow_mode_seconds ?? 0)

  let input = $state<HTMLTextAreaElement | undefined>(undefined)
  let picker = $state<HTMLInputElement | undefined>(undefined)
  let caret = $state(0)
  let highlighted = $state(0)
  let focused = $state(false)
  let composing = $state(false)
  let dismissed = $state('')
  let error = $state('')
  let uploading = $state(0)
  let drag = $state(false)
  let recording = $state(false)
  let transcribing = $state(false)
  let speechRec: { stop(): void } | null = null
  let mediaRec: MediaRecorder | null = null
  let audioChunks: Blob[] = []

  type SlashMenuEntry = SlashCommandItem & { isSkill?: boolean }
  const activeWsId = $derived(workspace.active?.workspace_id ?? null)
  const slashMatch = $derived(!draft.attachments.length && focused && !composing && dismissed !== draft.text
    ? /^\/([a-z0-9_-]*)$/i.exec(draft.text.slice(0, caret))
    : null)
  const slashItems = $derived.by((): SlashMenuEntry[] => {
    if (!slashMatch) return []
    const q = slashMatch[1].toLowerCase()
    const builtin: SlashMenuEntry[] = SLASH_COMMANDS.filter(item => item.name.slice(1).startsWith(q))
    const skillEntries: SlashMenuEntry[] = workspace.skills
      .filter(s => (s.scope === 'global' || s.workspace_id === activeWsId)
        && (s.slug.startsWith(q) || s.name.toLowerCase().includes(q)))
      .map(s => ({
        name: `/${s.slug}`,
        usage: `/${s.slug} · ${s.name}`,
        description: s.description || s.prompt_body.slice(0, 60),
        insert: s.prompt_body,
        isSkill: true,
      }))
    return [...builtin, ...skillEntries]
  })

  function appendVoiceText(spoken: string) {
    const clean = spoken.trim()
    if (!clean) return
    const next = draft.text ? `${draft.text.trimEnd()} ${clean}` : clean
    updateText(next, next.length)
  }

  async function toggleVoice() {
    error = ''
    if (recording) {
      speechRec?.stop()
      speechRec = null
      if (mediaRec && mediaRec.state !== 'inactive') mediaRec.stop()
      recording = false
      return
    }
    const win = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string; interimResults: boolean; continuous: boolean
        onresult: ((e: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null
        onerror: ((e: { error?: string }) => void) | null
        onend: (() => void) | null
        start(): void; stop(): void
      }
      webkitSpeechRecognition?: new () => {
        lang: string; interimResults: boolean; continuous: boolean
        onresult: ((e: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null
        onerror: ((e: { error?: string }) => void) | null
        onend: (() => void) | null
        start(): void; stop(): void
      }
    }
    const SpeechApi = win.SpeechRecognition ?? win.webkitSpeechRecognition
    if (SpeechApi) {
      try {
        const rec = new SpeechApi()
        rec.lang = navigator.language || 'zh-CN'
        rec.interimResults = false
        rec.continuous = false
        rec.onresult = (event) => {
          const parts: string[] = []
          for (let i = 0; i < event.results.length; i++) {
            const item = event.results[i]
            if (item?.[0]?.transcript) parts.push(item[0].transcript)
          }
          appendVoiceText(parts.join(' '))
        }
        rec.onerror = (e) => {
          if (e.error && e.error !== 'no-speech' && e.error !== 'aborted') error = `语音识别失败：${e.error}`
          recording = false
        }
        rec.onend = () => { recording = false; speechRec = null }
        speechRec = rec
        recording = true
        rec.start()
        return
      } catch {
        recording = false
      }
    }
    // Fallback: record audio and send to server Whisper proxy (/api/audio/transcribe)
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      error = '当前浏览器不支持语音输入。'
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      audioChunks = []
      const mr = new MediaRecorder(stream)
      mr.ondataavailable = (ev) => { if (ev.data.size > 0) audioChunks.push(ev.data) }
      mr.onstop = () => {
        stream.getTracks().forEach(t => t.stop())
        const blob = new Blob(audioChunks, { type: mr.mimeType || 'audio/webm' })
        audioChunks = []
        mediaRec = null
        if (!blob.size) return
        transcribing = true
        void transcribeAudio(blob)
          .then(text => appendVoiceText(text))
          .catch(failure => { error = errorText(failure) })
          .finally(() => { transcribing = false })
      }
      mediaRec = mr
      recording = true
      mr.start()
    } catch (failure) {
      error = errorText(failure)
      recording = false
    }
  }

  const mention = $derived(!slashItems.length ? /(?:^|\s)@([a-z0-9_-]*)$/i.exec(draft.text.slice(0, caret)) : null)
  const matches = $derived(!focused || !mention || dismissed === draft.text || composing ? [] :
    workspace.roomMembers.filter(member => {
      const query = mention?.[1].toLowerCase() ?? ''
      return member.username.includes(query) || member.display_name.toLowerCase().includes(query)
    }).slice(0, 8))

  const menuCount = $derived(slashItems.length || matches.length)
  const selected = $derived(Math.min(highlighted, Math.max(0, menuCount - 1)))

  function fit(node: HTMLTextAreaElement, _value: string) {
    if (CSS.supports('field-sizing', 'content')) return
    const resize = () => {
      node.style.height = 'auto'
      node.style.height = `${node.scrollHeight}px`
    }
    resize()
    return { update: resize }
  }

  function updateText(text: string, position: number) {
    workspace.saveDraft(key, { ...draft, text })
    caret = position
    highlighted = 0
    dismissed = ''
    if (text.trim() && !text.trim().startsWith('/')) workspace.announceTyping(channel, thread)
  }

  async function chooseMention(member: Member) {
    if (!mention) return
    const start = caret - mention[1].length - 1
    const end = caret + (draft.text.slice(caret).match(/^[a-z0-9_-]*/i)?.[0].length ?? 0)
    const inserted = '@' + member.username + ' '
    updateText(draft.text.slice(0, start) + inserted + draft.text.slice(end), start + inserted.length)
    await tick()
    input?.focus()
    input?.setSelectionRange(caret, caret)
  }

  async function chooseSlash(item: SlashCommandItem) {
    updateText(item.insert, item.insert.length)
    await tick()
    input?.focus()
    input?.setSelectionRange(caret, caret)
  }

  async function attach(list: File[]) {
    if (!list.length) return
    const origin = key
    const userId = workspace.user?.id
    const remaining = Math.max(0, 20 - draft.attachments.length - uploading)
    if (!remaining) { error = '每条消息最多附加 20 个文件。'; return }
    error = list.length > remaining ? '每条消息最多附加 20 个文件。' : ''
    const accepted = list.slice(0, remaining)
    uploading += accepted.length
    await Promise.all(accepted.map(async file => {
      try {
        const attachment = await upload(file)
        if (workspace.user?.id !== userId) return
        const current = workspace.drafts.get(origin) ?? empty
        workspace.drafts.set(origin, { ...current, attachments: [...current.attachments, attachment] })
      } catch (failure) {
        error = errorText(failure)
      } finally { uploading-- }
    }))
  }

  async function send() {
    if (uploading || (!draft.text.trim() && !draft.attachments.length)) return
    error = ''
    const parsed = sendMessageSchema.safeParse({
      content: draft.text,
      thread_root_id: thread,
      reply_to_id: reply?.id ?? null,
      attachments: draft.attachments,
    })
    if (!parsed.success) { error = parsed.error.issues[0]?.message ?? '消息格式有误。'; return }
    try {
      const textBackup = draft.text
      const pending = workspace.submit(channel, parsed.data)
      workspace.clearDraft(key)
      workspace.setReply(channel, thread, null)
      caret = 0
      await pending
      if (textBackup.trim().startsWith('/')) input?.focus()
    } catch (failure) { error = errorText(failure) }
  }

  function keydown(event: KeyboardEvent) {
    if (event.isComposing || composing || event.keyCode === 229) return
    if (menuCount > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        highlighted = (selected + (event.key === 'ArrowDown' ? 1 : -1) + menuCount) % menuCount
        return
      }
      if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
        event.preventDefault()
        if (slashItems.length) void chooseSlash(slashItems[selected])
        else if (matches.length) void chooseMention(matches[selected])
        return
      }
      if (event.key === 'Escape') { event.preventDefault(); dismissed = draft.text; return }
    }
    if (event.key === 'Escape' && reply) {
      event.preventDefault()
      workspace.setReply(channel, thread, null)
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send() }
  }

  async function insertPrefix(symbol: '@' | '/') {
    const position = input?.selectionStart ?? draft.text.length
    const before = draft.text.slice(0, position)
    const insert = symbol === '/' ? (before ? before : '/') : (before && !/\s$/.test(before) ? ' @' : '@')
    if (symbol === '/') {
      updateText('/', 1)
    } else {
      updateText(before + insert + draft.text.slice(input?.selectionEnd ?? position), position + insert.length)
    }
    await tick()
    input?.focus()
    input?.setSelectionRange(caret, caret)
  }
</script>

<div class="composer-wrap">
  {#if typers.length}
    <div class="typing-indicator" role="status">
      <span></span><span></span><span></span>
      {typers.slice(0, 3).join('、')}{typers.length > 3 ? ' 等' : ''}正在输入
    </div>
  {/if}
  {#if error}
    <div class="form-error composer-error" role="alert">
      <span>{error}</span>
      <button class="icon-button" aria-label="关闭提示" onclick={() => { error = '' }}><X size={14} /></button>
    </div>
  {/if}

  {#if slashItems.length}
    <div class="mention-menu" role="listbox" aria-label="斜杠命令与技能模板">
      <div class="mention-menu-title">快捷命令 &amp; Skill 模板</div>
      {#each slashItems as item, position (item.name)}
        <button type="button" role="option" aria-selected={selected === position} class:selected={selected === position}
          onpointerdown={(event) => event.preventDefault()} onclick={() => chooseSlash(item)}>
          {#if item.isSkill}<Sparkles size={15} class="muted" />{:else}<Terminal size={15} class="muted" />{/if}
          <span><strong>{item.usage}</strong><small>{item.description}</small></span>
          {#if item.isSkill}<span class="bot-tag">SKILL</span>{/if}
        </button>
      {/each}
    </div>
  {:else if matches.length}
    <div class="mention-menu" role="listbox" aria-label="提及成员">
      <div class="mention-menu-title">提及频道成员 / Agent</div>
      {#each matches as member, position (member.id)}
        <button type="button" role="option" aria-selected={selected === position} class:selected={selected === position}
          onpointerdown={(event) => event.preventDefault()} onclick={() => chooseMention(member)}>
          <Avatar user={member} size={26} online={member.online} status={member.presence_status} />
          <span><strong>{member.display_name}</strong><small>@{member.username}</small></span>
          {#if member.kind === 'bot'}<span class="bot-tag">{member.bot?.mode === 'provider' ? 'BOT' : 'AGENT'}</span>{/if}
        </button>
      {/each}
    </div>
  {/if}

  {#if !canSend}
    <div class="composer-locked" role="status">
      <Lock size={15} />
      <span>{isArchived ? '此频道已归档为只读状态，历史记录完整保留。' : '你没有权限在此频道发送消息。'}</span>
    </div>
  {:else}
  <form class="composer" class:drag onsubmit={(event) => { event.preventDefault(); void send() }}
    ondragover={(event) => { if (event.dataTransfer?.types.includes('Files')) { event.preventDefault(); drag = true } }}
    ondragleave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) drag = false }}
    ondrop={(event) => { event.preventDefault(); drag = false; void attach(Array.from(event.dataTransfer?.files ?? [])) }}>
    {#if reply}
      <div class="composer-reply">
        <Quote size={13} />
        <span>回复 <strong>{reply.webhook_name ?? reply.author.display_name}</strong>：{reply.content.slice(0, 80) || '[附件]'}</span>
        <button type="button" class="icon-button" aria-label="取消引用" onclick={() => workspace.setReply(channel, thread, null)}>
          <X size={14} />
        </button>
      </div>
    {/if}
    {#if draft.attachments.length || uploading}
      <div class="draft-attachments">
        {#each draft.attachments as file, index (file.url)}
          <span class="draft-file">
            {#if imageMime(file.mime)}
              <button type="button" title={file.name} onclick={() => preview(file)}><img src={file.url} alt={file.name} /></button>
            {/if}
            <span><strong title={file.name}>{file.name}</strong><small>{formatSize(file.size)}</small></span>
            <button class="icon-button" type="button" aria-label={'移除 ' + file.name} onclick={() => {
              workspace.drafts.set(key, { ...draft, attachments: draft.attachments.filter((_, position) => position !== index) })
            }}><X size={14} /></button>
          </span>
        {/each}
        {#if uploading}<span class="uploading"><span class="spinner"></span> 正在上传 {uploading} 个文件</span>{/if}
      </div>
    {/if}
    <div class="composer-main">
      <textarea bind:this={input} use:fit={draft.text} value={draft.text} {placeholder} aria-label={placeholder} maxlength={60000}
        rows="1"
        oninput={(event) => updateText(event.currentTarget.value, event.currentTarget.selectionStart)}
        onfocus={() => { focused = true; caret = input?.selectionStart ?? 0 }}
        onblur={() => { focused = false }}
        onclick={() => { caret = input?.selectionStart ?? 0 }}
        onselect={() => { caret = input?.selectionStart ?? 0 }}
        onkeyup={() => { caret = input?.selectionStart ?? 0 }}
        oncompositionstart={() => { composing = true }}
        oncompositionend={() => { composing = false }}
        onkeydown={keydown}
        onpaste={(event) => {
          const files = Array.from(event.clipboardData?.files ?? []).filter(file => imageMime(file.type))
          if (files.length) { event.preventDefault(); void attach(files) }
        }}></textarea>
    </div>
    <div class="composer-controls">
      {#if canAttach}
        <button type="button" class="icon-button" title="附件" aria-label="添加附件" onclick={() => picker?.click()}><Paperclip size={16} /></button>
      {/if}
      <button type="button" class="icon-button" title="@提及" aria-label="提及成员" onclick={() => void insertPrefix('@')}><AtSign size={16} /></button>
      <button type="button" class="icon-button" title="斜杠命令与 Skill" aria-label="斜杠命令" onclick={() => void insertPrefix('/')}><Terminal size={15} /></button>
      <button type="button" class="icon-button voice-btn" class:recording={recording} disabled={transcribing}
        title={recording ? '点击停止语音输入' : transcribing ? '正在转写语音…' : '语音输入'}
        aria-label="语音输入" onclick={() => void toggleVoice()}>
        {#if recording}<MicOff size={15} />{:else}<Mic size={15} />{/if}
      </button>
      {#if slowModeSec > 0}
        <span class="slow-mode-pill" title={`慢速模式：每 ${slowModeSec} 秒可发言 1 次`}><Clock size={11} /> {slowModeSec}s</span>
      {/if}
      <button type="submit" class="send-button" title="发送" aria-label="发送消息"
        disabled={uploading > 0 || (!draft.text.trim() && !draft.attachments.length)}><ArrowUp size={16} strokeWidth={2.4} /></button>
    </div>
    <input bind:this={picker} type="file" multiple hidden onchange={(event) => {
      void attach(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = ''
    }} />
  </form>
  {/if}
</div>
