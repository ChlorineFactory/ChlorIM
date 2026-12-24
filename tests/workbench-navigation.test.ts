import type { CodeTreeResponse } from '@chiorim/shared'
import { expect, test, vi } from 'vitest'
import { messageMentions } from '@chiorim/shared'
import { channelFilePath, findProjectFiles, lineRange, parseDiff } from '../apps/web/src/lib/workbench.js'

test('maps repository paths only with a known matching channel prefix', () => {
  expect(channelFilePath('src/a.ts', '')).toBe('src/a.ts')
  expect(channelFilePath('web/src/界面.ts', 'web/')).toBe('src/界面.ts')
  expect(channelFilePath('web/src/a')).toBeNull()
  for (const path of ['website/a', 'web//a', 'web/../a', 'web/./a', 'web/']) expect(channelFilePath(path, 'web/')).toBeNull()
})

test('numbers both sides of unified diff hunks without counting file headers', () => {
  const diff = parseDiff(['--- a/foo', '+++ b/foo', '@@ -7,2 +7,2 @@ function', ' same', '-old', '+++new',
    '\\ No newline at end of file', '@@ -16,0 +17 @@', '+added', ''].join('\n'))
  expect(diff).toMatchObject({ hunks: [2, 7], added: 2, removed: 1 })
  expect(diff.rows.slice(3, 6)).toEqual([
    { text: ' same', kind: 'context', old: 7, next: 7 }, { text: '-old', kind: 'del', old: 8 },
    { text: '+++new', kind: 'add', next: 8 },
  ])
  expect(diff.rows.at(-1)?.next).toBe(17)
})

test('validates both ends of line ranges and accepts copied locations', () => {
  expect(lineRange('#L9-L2', 10)).toEqual({ start: 2, end: 9 })
  expect(lineRange('4', 4)).toEqual({ start: 4, end: 4 })
  for (const input of ['0', '1-5', '0:1', 'word']) expect(lineRange(input, 4)).toBeNull()
})

test('ignores mentions inside review diffs and fenced examples', () => {
  const content = ['@Reviewer', '~~~~diff', '+ @all @robot', '~~~', '@other', '~~~~', '@After', '```js', '@skip', '```'].join('\n')
  expect([...messageMentions(content)]).toEqual(['reviewer', 'after'])
})

function tree(count: number, kind: 'dir' | 'file'): CodeTreeResponse {
  return { root: '/', path: '/', rel_path: '', parent_rel: null, remote_bot_id: null,
    entries: Array.from({ length: count }, (_, i) => ({ name: 'a' + i, path: '/a' + i, rel_path: 'a' + i, kind })) }
}

test('project search bounds directory scans and reports incomplete results', async () => {
  const directory = vi.fn(async (path: string) => path ? tree(0, 'file') : tree(80, 'dir'))
  const signal = new AbortController().signal
  const progress = vi.fn()
  expect(await findProjectFiles('a', directory, signal, progress)).toEqual({ partial: true, skipped: 0 })
  expect(directory).toHaveBeenCalledTimes(60)
  const result = await findProjectFiles('A', async () => tree(210, 'file'), signal, progress)
  expect(result.partial).toBe(true)
  expect(progress.mock.lastCall?.[0]).toHaveLength(200)
})

test('project search discards pending results when cancelled', async () => {
  const request = new AbortController()
  const progress = vi.fn()
  const search = findProjectFiles('a', async () => tree(5, 'file'), request.signal, progress)
  request.abort()
  await expect(search).rejects.toMatchObject({ name: 'AbortError' })
  expect(progress).not.toHaveBeenCalled()
})
