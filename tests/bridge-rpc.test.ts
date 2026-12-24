import { expect, test, vi } from 'vitest'
import { createBridgeRpc } from '../apps/server/src/bridge-rpc.js'

const query = { type: 'fs.list', request_id: '1', path: '/project' } as const
const reply = { type: 'fs.list.result', request_id: '1', path: '/project', parent: null, entries: [] } as const

test('only coalesces concurrent identical reads on the same connection and ignores mismatched responses', async () => {
  const send = vi.fn(() => true)
  const device = createBridgeRpc(send)
  const other = createBridgeRpc(send)
  const first = device.request(query)
  const same = device.request({ ...query, request_id: '2' })
  const disconnected = other.request(query)
  expect(send).toHaveBeenCalledTimes(2)
  device.receive({ type: 'models.list.result', request_id: '1', catalog: null })
  device.receive({ ...reply, entries: [] })
  other.disconnect()
  await expect(disconnected).rejects.toMatchObject({ code: 'DEVICE_OFFLINE' })
  expect(await Promise.all([first, same])).toEqual([reply, reply])
  const fresh = device.request({ ...query, request_id: '3' })
  expect(send).toHaveBeenCalledTimes(3)
  device.receive({ ...reply, entries: [], request_id: '3', error: 'missing' })
  await expect(fresh).rejects.toMatchObject({ code: 'INVALID_PATH' })
})

test('cleans up timers after send errors and timeouts and accepts a fresh request', async () => {
  vi.useFakeTimers()
  try {
    const device = createBridgeRpc(vi.fn(() => true).mockReturnValueOnce(false))
    await expect(device.request(query)).rejects.toMatchObject({ code: 'DEVICE_OFFLINE' })
    const expired = expect(device.request(query)).rejects.toMatchObject({ code: 'BRIDGE_TIMEOUT' })
    await vi.advanceTimersByTimeAsync(8000)
    await expired
    const next = device.request({ ...query, request_id: 'next' })
    device.receive({ ...reply, entries: [] })
    device.receive({ ...reply, entries: [], request_id: 'next' })
    expect((await next).request_id).toBe('next')
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

test('does not coalesce steering commands even when their text is identical', async () => {
  const send = vi.fn(() => true)
  const device = createBridgeRpc(send)
  const command = { type: 'run.steer', run_id: 'run', instruction: { id: 'a'.repeat(32), text: 'inspect' } } as const
  const first = device.request({ ...command, request_id: 'a' })
  const second = device.request({ ...command, request_id: 'b' })
  expect(send).toHaveBeenCalledTimes(2)
  device.receive({ type: 'run.steer.result', request_id: 'b', status: 'rejected' })
  device.receive({ type: 'run.steer.result', request_id: 'a', status: 'queued' })
  expect((await first).status).toBe('queued')
  expect((await second).status).toBe('rejected')
})
