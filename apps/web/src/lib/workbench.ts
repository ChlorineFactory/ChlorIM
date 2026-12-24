import type { CodeTreeEntry, CodeTreeResponse } from '@chiorim/shared'

export function channelFilePath(path: string, prefix?: string) {
  // Older Bridges don't report the repository prefix. Don't guess a path.
  if (prefix === undefined || !path.startsWith(prefix)) return null
  const relative = path.slice(prefix.length)
  return relative.split('/').some(part => !part || part === '..' || part === '.') ? null : relative
}

export function parseDiff(diff: string) {
  const hunks: number[] = []
  let old = 0, next = 0, added = 0, removed = 0, inside = false
  const rows = diff.replace(/\n$/, '').split('\n').map((text, index) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text)
    if (match) {
      old = Number(match[1])
      next = Number(match[2])
      hunks.push(index)
      inside = true
      return { text, kind: 'hunk' }
    }
    if (text.startsWith('diff ')) inside = false
    if (inside && text.startsWith('+')) {
      added++
      return { text, kind: 'add', next: next++ }
    }
    if (inside && text.startsWith('-')) {
      removed++
      return { text, kind: 'del', old: old++ }
    }
    if (inside && text.startsWith(' ')) return { text, kind: 'context', old: old++, next: next++ }
    return { text, kind: 'meta' }
  })
  return { rows, hunks, added, removed }
}

export function lineRange(input: string, count: number) {
  const match = /^#?L?(\d+)(?:\s*[-:]\s*L?(\d+))?$/i.exec(input.trim())
  if (!match) return null
  const start = Number(match[1]), end = Number(match[2] ?? match[1])
  return start > 0 && end > 0 && start <= count && end <= count
    ? { start: Math.min(start, end), end: Math.max(start, end) } : null
}

// Explicit searches only: bounded breadth-first reads over the existing,
// permission-checked tree endpoint. Never download file contents for a search.
export async function findProjectFiles(
  term: string, load: (path: string) => Promise<CodeTreeResponse>, signal: AbortSignal,
  progress: (matches: CodeTreeEntry[], scanned: number) => void,
) {
  const query = term.trim().toLowerCase()
  const paths = ['']
  const seen = new Set<string>()
  const matches: CodeTreeEntry[] = []
  let scanned = 0, skipped = 0, partial = false
  while (scanned < paths.length && scanned < 60 && matches.length < 200) {
    signal.throwIfAborted()
    const batch = paths.slice(scanned, Math.min(scanned + 3, 60))
    const pages = await Promise.allSettled(batch.map(load))
    signal.throwIfAborted()
    for (const page of pages) {
      scanned++
      if (page.status === 'rejected') { skipped++; continue }
      if (page.value.entries.length >= 300) partial = true
      for (const item of page.value.entries) {
        if (seen.has(item.path)) continue
        seen.add(item.path)
        if (item.kind === 'dir') {
          if (paths.length < 60) paths.push(item.rel_path)
          else partial = true
        } else if (item.rel_path.toLowerCase().includes(query)) {
          if (matches.length === 200) { partial = true; break }
          matches.push(item)
        }
      }
    }
    progress(matches.slice(), scanned)
  }
  return { skipped, partial: partial || scanned < paths.length }
}
