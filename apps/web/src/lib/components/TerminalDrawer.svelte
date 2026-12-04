<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte'
  import { Ban, CornerDownLeft, RefreshCw, Terminal as TerminalIcon, Trash2 } from 'lucide-svelte'
  import { terminalDownSchema } from '@chiorim/shared'
  import type { Channel } from '@chiorim/shared'
  import type { Workspace } from '$lib/stores/workspace.svelte'

  let { workspace, channel }: { workspace: Workspace; channel: Channel } = $props()

  const ANSI_COLORS: Record<number, string> = {
    30: '#5d7970', 31: '#f87171', 32: '#4ade80', 33: '#fbbf24', 34: '#60a5fa', 35: '#c084fc', 36: '#2dd4bf', 37: '#e2e8f0',
    90: '#84a197', 91: '#fca5a5', 92: '#86efac', 93: '#fde68a', 94: '#93c5fd', 95: '#d8b4fe', 96: '#5eead4', 97: '#ffffff',
  }

  type Span = { text: string; color?: string; bold?: boolean }

  let connState = $state<'connecting' | 'connected' | 'closed' | 'error'>('connecting')
  let info = $state('')
  let cmd = $state('')
  let rawOutput = $state('')
  let viewport = $state<HTMLDivElement | null>(null)
  let socket: WebSocket | null = null
  let lastChannelId = ''

  const rendered = $derived.by(() => {
    // Strip OSC / CSI non-SGR control sequences and keep SGR color codes cleanly.
    const cleaned = rawOutput
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
      .replace(/\x1b\[[0-9;?]*[A-LN-Za-ln-z]/g, '')
      .replace(/\r\n/g, '\n')
      .replace(/[^\n]*\r/g, '')
    const spans: Span[] = []
    const re = /\x1b\[([0-9;]*)m/g
    let last = 0
    let color: string | undefined
    let bold = false
    let match: RegExpExecArray | null
    while ((match = re.exec(cleaned)) !== null) {
      if (match.index > last) spans.push({ text: cleaned.slice(last, match.index), color, bold })
      const codes = (match[1] || '0').split(';').map(n => Number(n) || 0)
      for (const code of codes) {
        if (code === 0) { color = undefined; bold = false }
        else if (code === 1) bold = true
        else if (code === 22) bold = false
        else if (code === 39) color = undefined
        else if (ANSI_COLORS[code]) color = ANSI_COLORS[code]
      }
      last = match.index + match[0].length
    }
    if (last < cleaned.length) spans.push({ text: cleaned.slice(last), color, bold })
    return spans
  })

  function scrollBottom() {
    void tick().then(() => {
      if (viewport) viewport.scrollTop = viewport.scrollHeight
    })
  }

  function disconnect() {
    const ws = socket
    socket = null
    if (ws && ws.readyState <= WebSocket.OPEN) ws.close()
  }

  function connect() {
    disconnect()
    if (!workspace.user?.is_admin) {
      connState = 'error'
      info = '仅管理员可使用频道内嵌终端'
      return
    }
    connState = 'connecting'
    info = '正在连接终端…'
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const ws = new WebSocket(`${proto}//${location.host}/ws/terminal?channel_id=${encodeURIComponent(channel.id)}&cols=100&rows=28`)
    socket = ws
    ws.onmessage = (event: MessageEvent<string>) => {
      if (socket !== ws) return
      try {
        const parsed = terminalDownSchema.safeParse(JSON.parse(event.data))
        if (!parsed.success) return
        const msg = parsed.data
        if (msg.type === 'ready') {
          connState = 'connected'
          info = `${msg.shell.split('/').pop()} · ${msg.pty ? 'PTY' : 'pipe'}`
        } else if (msg.type === 'output') {
          rawOutput = (rawOutput + msg.data).slice(-120_000)
          scrollBottom()
        } else if (msg.type === 'exit') {
          connState = 'closed'
          info = `进程已退出 (${msg.code ?? msg.signal ?? 0})`
          rawOutput += `\n[Process exited: ${msg.code ?? msg.signal ?? 0}]\n`
          scrollBottom()
        } else if (msg.type === 'error') {
          connState = 'error'
          info = msg.message
          rawOutput += `\n[Error: ${msg.message}]\n`
          scrollBottom()
        }
      } catch { /* ignore */ }
    }
    ws.onclose = () => {
      if (socket !== ws) return
      if (connState === 'connecting' || connState === 'connected') {
        connState = 'closed'
        info = '终端连接已关闭'
      }
    }
  }

  function sendInput(data: string) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return
    socket.send(JSON.stringify({ type: 'input', data }))
  }

  function runLine(event: SubmitEvent) {
    event.preventDefault()
    sendInput(cmd + '\r')
    cmd = ''
  }

  function onViewportKey(event: KeyboardEvent) {
    if (event.metaKey) return
    if (event.ctrlKey && event.key.toLowerCase() === 'c') {
      event.preventDefault()
      sendInput('\x03')
      return
    }
    if (event.ctrlKey && event.key.toLowerCase() === 'l') {
      event.preventDefault()
      rawOutput = ''
      return
    }
    if (event.key === 'Enter') { event.preventDefault(); sendInput('\r') }
    else if (event.key === 'Backspace') { event.preventDefault(); sendInput('\x7f') }
    else if (event.key === 'Tab') { event.preventDefault(); sendInput('\t') }
    else if (event.key === 'ArrowUp') { event.preventDefault(); sendInput('\x1b[A') }
    else if (event.key === 'ArrowDown') { event.preventDefault(); sendInput('\x1b[B') }
    else if (event.key.length === 1 && !event.ctrlKey && !event.altKey) {
      event.preventDefault()
      sendInput(event.key)
    }
  }

  $effect(() => {
    const id = channel.id
    if (id !== lastChannelId) {
      lastChannelId = id
      rawOutput = ''
      untrack(() => { connect() })
    }
  })

  onDestroy(disconnect)
</script>

<div class="wb-shell">
  <div class="wb-bar">
    <span class="wb-term-status">
      <span class="wb-dot" class:ok={connState === 'connected'} class:err={connState === 'error'}></span>
      <TerminalIcon size={12} />
      <span class="truncate">{info || '终端'}</span>
    </span>
    <button type="button" class="button quiet compact" disabled={connState !== 'connected'} onclick={() => sendInput('\x03')} title="发送 Ctrl+C">
      <Ban size={12} /> Ctrl+C
    </button>
    <button type="button" class="icon-button" onclick={() => { rawOutput = '' }} title="清屏" aria-label="清屏">
      <Trash2 size={13} />
    </button>
    <button type="button" class="icon-button" onclick={connect} title="重新连接" aria-label="重新连接">
      <RefreshCw size={13} />
    </button>
  </div>

  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div class="wb-term-view" bind:this={viewport} tabindex="0" role="region" aria-label="交互式终端输出" onkeydown={onViewportKey}>
    {#if !rendered.length && connState === 'connecting'}
      <span class="muted">正在启动 Shell…</span>
    {:else}
      <pre>{#each rendered as span}<span style:color={span.color} style:font-weight={span.bold ? 650 : undefined}>{span.text}</span>{/each}</pre>
    {/if}
  </div>

  <form class="wb-term-input" onsubmit={runLine}>
    <span class="wb-term-prompt">$</span>
    <input bind:value={cmd} disabled={connState !== 'connected'} placeholder="输入命令回车执行，或点击上方终端区域直接交互…" autocomplete="off" spellcheck={false} />
    <button type="submit" class="button primary compact" disabled={connState !== 'connected'}>
      <CornerDownLeft size={12} /> 执行
    </button>
  </form>
</div>
