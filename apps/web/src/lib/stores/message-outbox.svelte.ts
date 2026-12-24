import { clientUpSchema, sendMessageSchema, type ClientUp, type SendMessageRequest } from '@chiorim/shared'
import { ApiFailure, clientNonce, errorText, sendMessage } from '$lib/api'

export type PendingMessage = {
  nonce: string
  channel: string
  payload: SendMessageRequest
  createdAt: number
  state: 'sending' | 'failed' | 'unconfirmed'
  error?: string
}

export class MessageOutbox {
  pending = $state<PendingMessage[]>([])
  private timers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(private transmit: (event: ClientUp) => boolean) {}

  reset() {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    this.pending = []
  }

  disconnected() {
    // HTTP fallback sends are independent of socket acknowledgements.
    for (const nonce of this.timers.keys()) {
      this.fail(nonce, '连接中断，发送结果尚未确认。', 'unconfirmed')
    }
  }

  async send(channel: string, raw: SendMessageRequest, signal: AbortSignal) {
    const payload = sendMessageSchema.parse(raw)
    const nonce = clientNonce()
    this.pending = [...this.pending, { nonce, channel, payload, createdAt: Date.now(), state: 'sending' }]
    if (!navigator.onLine) {
      this.fail(nonce, '当前离线，恢复网络后可重试')
      return
    }
    const event = clientUpSchema.parse({ type: 'message.send', channel_id: channel, ...payload, client_nonce: nonce })
    if (this.transmit(event)) {
      this.timers.set(nonce, setTimeout(() => this.fail(nonce, '服务器尚未确认这条消息。', 'unconfirmed'), 12_000))
      return
    }
    try {
      const sent = await sendMessage(channel, payload, signal)
      if (signal.aborted) return
      this.dismiss(nonce)
      return sent
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof ApiFailure && error.status === 401) throw error
      this.fail(nonce, errorText(error), error instanceof ApiFailure ? 'failed' : 'unconfirmed')
    }
  }

  fail(nonce: string, error: string, state: PendingMessage['state'] = 'failed') {
    clearTimeout(this.timers.get(nonce))
    this.timers.delete(nonce)
    this.pending = this.pending.map(item => item.nonce === nonce ? { ...item, error, state } : item)
  }

  dismiss(nonce: string) {
    clearTimeout(this.timers.get(nonce))
    this.timers.delete(nonce)
    this.pending = this.pending.filter(item => item.nonce !== nonce)
  }
}
