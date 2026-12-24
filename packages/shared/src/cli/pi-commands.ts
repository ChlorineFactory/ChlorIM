import type { Writable } from 'node:stream'
import type { SteerResult } from '../domain.js'
import type { OnSteerReady, Steer } from './common.js'
import { object } from './common.js'

// One RPC lifetime per ChiorIM run. Across tasks only the session ID survives:
// cwd, permissions, model, sender and per-run credentials must never be recycled.
export function piCommands(prompt: string, signal: AbortSignal, ready?: OnSteerReady) {
  let stdin: Writable | undefined
  let accepted = false
  let started = false
  let announced = false
  let closed = false
  let pending: { id: string; finish: (result: SteerResult) => void } | undefined

  const steer: Steer = async ({ id, text }) => {
    if (closed || signal.aborted || !stdin?.writable || pending) return 'rejected'
    const stream = stdin
    return new Promise<SteerResult>(resolve => {
      const timer = setTimeout(() => finish('unknown'), 3500)
      function finish(status: SteerResult) {
        if (pending?.id !== id) return
        pending = undefined
        clearTimeout(timer)
        resolve(status)
      }
      pending = { id, finish }
      // Send text as structured conversation data, never as a slash command.
      const command = { type: 'steer', id, message: JSON.stringify({ message: text }) }
      stream.write(JSON.stringify(command) + '\n', err => { if (err) finish('unknown') })
    })
  }

  function close() {
    if (closed) return
    closed = true
    pending?.finish('unknown')
    stdin?.end()
  }

  return {
    start(stream: Writable) {
      stdin = stream
      stream.write(JSON.stringify({ id: 'initial', type: 'prompt', message: prompt }) + '\n')
    },
    consume(event: Record<string, unknown>) {
      if (event.type === 'agent_start') started = true
      if (event.type === 'response') {
        const disposition = object(event.data).disposition
        if (event.id === 'initial' && event.command === 'prompt') {
          if (!event.success || disposition !== 'started') throw new Error('Pi did not start the prompt')
          accepted = true
        } else if (pending && event.id === pending.id && event.command === 'steer') {
          pending.finish(!event.success ? 'rejected' : disposition === 'queued' ? 'queued' : 'unknown')
        }
      }
      if (!announced && started && accepted && !closed) {
        announced = true
        ready?.(steer)
      }
    },
    close,
  }
}
