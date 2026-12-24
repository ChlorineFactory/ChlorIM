import type { SteeringBlock, SteerRequest, SteerResult } from '@chiorim/shared'
import type { Steer } from '@chiorim/shared/cli'
import { fail } from './errors.js'

// Each request ID is single-use within a run. A lost confirmation is never a
// reason to enqueue the same instruction again, even across browser retries.
export class RunSteering {
  readonly block: SteeringBlock
  private closed = false
  private inflight?: Promise<SteerResult>

  constructor(runId: string, sender: string, private send: Steer, private publish: () => void) {
    this.block = { type: 'steering', run_id: runId, sender_id: sender, entries: [] }
  }

  async submit(input: SteerRequest): Promise<SteerResult> {
    const entries = this.block.entries
    const previous = entries.find(item => item.id === input.id)
    if (previous) {
      if (previous.text !== input.text) fail(409, 'STEER_CONFLICT', '这条追加指令的编号已被使用。')
      return previous.status === 'pending' ? this.inflight! : previous.status
    }
    if (this.closed) return 'rejected'
    if (this.inflight) fail(409, 'STEER_BUSY', '上一条追加指令正在等待确认。')
    if (entries.length >= 16) fail(409, 'STEER_LIMIT', '单次任务最多追加 16 条指令。')
    const entry: SteeringBlock['entries'][number] = { ...input, status: 'pending' }
    entries.push(entry)
    this.publish()
    this.inflight = this.send(input).catch((): SteerResult => 'unknown').then(result => {
      if (this.closed) return 'unknown' as const
      entry.status = result
      this.publish()
      return result
    }).finally(() => { this.inflight = undefined })
    return this.inflight
  }

  close() {
    this.closed = true
    for (const entry of this.block.entries) if (entry.status === 'pending') entry.status = 'unknown'
  }
}
