import { clientDownSchema, type ClientDown, type ClientUp } from '@chiorim/shared'
import { ApiFailure, getSession } from '$lib/api'

type Handlers = {
  receive: (event: ClientDown) => void
  disconnected: () => void
  sessionEnded: () => void
  report: (error: unknown) => void
}

export class WorkspaceConnection {
  status = $state<'connecting' | 'connected' | 'reconnecting'>('connecting')
  private socket?: WebSocket
  private heartbeat?: ReturnType<typeof setInterval>
  private reconnectTimer?: ReturnType<typeof setTimeout>
  private readyTimer?: ReturnType<typeof setTimeout>
  private attempts = 0
  private pongAt = 0
  private sessionConfirmed = false

  constructor(private handlers: Handlers) {}

  start(userId: string, signal: AbortSignal) {
    if (signal.aborted) return
    signal.addEventListener('abort', () => {
      const ws = this.socket
      this.socket = undefined
      ws?.close()
      clearTimeout(this.reconnectTimer)
      this.stopHeartbeat()
      this.status = 'connecting'
      this.attempts = 0
      this.sessionConfirmed = false
    }, { once: true })
    this.connect(userId, signal)
  }

  private stopHeartbeat() {
    clearTimeout(this.readyTimer)
    clearInterval(this.heartbeat)
  }

  private ready(ws: WebSocket) {
    this.attempts = 0
    this.sessionConfirmed = true
    this.status = 'connected'
    this.pongAt = Date.now()
    this.stopHeartbeat()
    this.heartbeat = setInterval(() => {
      if (Date.now() - this.pongAt > 55_000) ws.close()
      else this.send({ type: 'ping' })
    }, 25_000)
  }

  private connect(userId: string, signal: AbortSignal) {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws/client`)
    this.socket = ws
    this.readyTimer = setTimeout(() => ws.close(), 12_000)
    ws.onmessage = (event: MessageEvent<string>) => {
      if (this.socket !== ws) return
      try {
        const parsed = clientDownSchema.safeParse(JSON.parse(event.data))
        if (!parsed.success) return
        const data = parsed.data
        if (data.type === 'pong') { this.pongAt = Date.now(); return }
        if (data.type === 'ready') {
          if (data.user.id !== userId) { this.handlers.sessionEnded(); return }
          this.ready(ws)
        }
        this.handlers.receive(data)
      } catch (error) { this.handlers.report(error) }
    }
    ws.onclose = () => {
      if (this.socket !== ws || signal.aborted) return
      this.socket = undefined
      this.stopHeartbeat()
      this.status = 'reconnecting'
      this.handlers.disconnected()
      const timeout = Math.min(30_000, 500 * 2 ** Math.min(this.attempts++, 6))
      this.reconnectTimer = setTimeout(() => {
        if (signal.aborted) return
        void this.reconnect(userId, signal)
      }, Math.round(timeout * (0.8 + Math.random() * 0.2)))
    }
  }

  private async reconnect(userId: string, signal: AbortSignal) {
    try {
      if (this.attempts >= 2 || this.sessionConfirmed) {
        const session = await getSession(signal)
        if (signal.aborted) return
        if (session.user?.id !== userId) {
          this.handlers.sessionEnded()
          return
        }
      }
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof ApiFailure && error.status === 401) { this.handlers.report(error); return }
    }
    if (!signal.aborted) this.connect(userId, signal)
  }

  send(event: ClientUp) {
    if (this.status !== 'connected' || this.socket?.readyState !== WebSocket.OPEN) return false
    this.socket.send(JSON.stringify(event))
    return true
  }
}
