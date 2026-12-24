export type SourceTab = {
  path: string
  start: number | null
  end: number | null
  scroll: number
}

// Scoped to the active channel, host and directory. Keep navigation and the
// unsent commit message, never file contents or a stale Git snapshot.
export class WorkbenchSession {
  gitPath = $state<string | null>(null)
  staged = $state(false)
  commit = $state('')
  writing = $state(false)
  revision = $state(0)
  wide = $state(false)
  tabs = $state<SourceTab[]>([])
  active = $state('')
  current = $derived(this.tabs.find(tab => tab.path === this.active))

  open(path: string, start?: number, end?: number) {
    if (!this.tabs.some(tab => tab.path === path)) {
      this.tabs.push({ path, start: null, end: null, scroll: 0 })
      if (this.tabs.length > 10) this.tabs.shift()
    }
    this.active = path
    if (start && this.current) {
      this.current.start = start
      this.current.end = end ?? start
      this.current.scroll = 0
    }
  }

  close(path: string) {
    const index = this.tabs.findIndex(tab => tab.path === path)
    if (index < 0) return
    this.tabs.splice(index, 1)
    if (path === this.active) this.active = (this.tabs[index] ?? this.tabs[index - 1])?.path ?? ''
  }
}
