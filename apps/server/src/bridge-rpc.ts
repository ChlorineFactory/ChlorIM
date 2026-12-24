import type { BridgeDown, BridgeUp } from '@chiorim/shared'
import { ApiFailure } from './errors.js'

type Query = Extract<BridgeDown, { request_id: string }>
export type BridgeReply = Extract<BridgeUp, { request_id: string }>
type ResponseFor<Q extends Query> = Extract<BridgeReply, { type: `${Q['type']}.result` }>

const timeouts: Record<Query['type'], number> = {
  'fs.list': 8_000, 'fs.tree': 10_000, 'fs.read': 10_000, 'git.exec': 12_000, 'models.list': 8_000, 'run.steer': 6_000,
}

/** One queue per connection. Only identical, in-flight reads share a round trip. */
export function createBridgeRpc(send: (query: Query) => boolean) {
  const pending = new Map<string, { accept: (reply: BridgeReply) => void; fail: (error: Error) => void }>()
  const reads = new Map<string, Promise<BridgeReply>>()

  function request<Q extends Query>(query: Q): Promise<ResponseFor<Q>> {
    const { request_id, ...payload } = query
    // Steering is a command, not a cacheable read. Never merge two attempts.
    const key = query.type === 'run.steer' ? request_id : JSON.stringify(payload)
    const inflight = reads.get(key)
    if (inflight) return inflight as Promise<ResponseFor<Q>>
    if (pending.size >= 64) return Promise.reject(new ApiFailure(429, 'DEVICE_BUSY', 'Device is busy'))
    const result = new Promise<BridgeReply>((resolve, reject) => {
      const timer = setTimeout(() => fail(new ApiFailure(504, 'BRIDGE_TIMEOUT', 'Device did not respond in time')), timeouts[query.type])
      function clear() {
        clearTimeout(timer)
        pending.delete(request_id)
      }
      function fail(error: Error) { clear(); reject(error) }
      pending.set(request_id, { fail, accept(reply) {
        if (reply.type !== query.type + '.result') return
        if ('error' in reply && reply.error) {
          fail(new ApiFailure(400, query.type === 'git.exec' ? 'GIT_ERROR' : 'INVALID_PATH', reply.error))
          return
        }
        clear()
        resolve(reply)
      } })
      try {
        if (send(query)) return
      } catch { /* Socket closed between the readiness check and the write. */ }
      fail(new ApiFailure(503, 'DEVICE_OFFLINE', 'Device connection lost'))
    }).finally(() => reads.delete(key))
    reads.set(key, result)
    return result as Promise<ResponseFor<Q>>
  }

  return {
    request,
    receive(reply: BridgeReply) { pending.get(reply.request_id)?.accept(reply) },
    disconnect() {
      for (const item of pending.values()) item.fail(new ApiFailure(503, 'DEVICE_OFFLINE', 'Device disconnected'))
    },
  }
}
