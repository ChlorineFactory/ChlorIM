import { replaceState } from '$app/navigation'
import { page } from '$app/state'
import { SETTINGS, settingsTabFromHash } from '$lib/settings-registry'
import type { SettingsTab } from '$lib/settings-registry'
import type { ConfirmRequest } from './workspace.svelte'

type SettingsIntent = { channelId?: string; subTab?: string; botId?: string }

export class SettingsNavigation {
  tab = $state<SettingsTab | null>(null)
  intent = $state<SettingsIntent | null>(null)
  dirty = $state(false)
  showContent = $state(false)
  private drafts = new Map<symbol, 'form' | 'credentials' | 'saving'>()
  private confirmingLeave = false

  constructor(
    private isAdmin: () => boolean,
    private confirm: (options: Omit<ConfirmRequest, 'resolve'>) => Promise<boolean>,
  ) {}

  trackDraft(kind: 'form' | 'credentials' | 'saving' = 'form') {
    const draft = Symbol()
    this.drafts.set(draft, kind)
    this.dirty = true
    return () => {
      this.drafts.delete(draft)
      this.dirty = this.drafts.size > 0
    }
  }

  async canLeave() {
    if (!this.dirty) return true
    if (this.confirmingLeave || [...this.drafts.values()].includes('saving')) return false
    this.confirmingLeave = true
    try {
      if ([...this.drafts.values()].includes('credentials')) {
        return await this.confirm({
          title: '还没有保存一次性凭据',
          description: '离开后无法再次查看连接命令和 Token。如未保存，需要轮换凭据并重新连接。',
          confirmLabel: '仍然离开', danger: true,
        })
      }
      return await this.confirm({
        title: '放弃未保存的修改？',
        description: '离开后，当前表单里的修改会丢失。',
        confirmLabel: '放弃修改',
        danger: true,
      })
    } finally {
      this.confirmingLeave = false
    }
  }

  async open(tab?: SettingsTab, intent: SettingsIntent | null = null) {
    const entry = SETTINGS.find(item => item.id === (tab ?? 'profile'))
    const next = entry && (!entry.adminOnly || this.isAdmin()) ? entry.id : 'profile'
    const changing = this.tab !== next || !tab || intent !== null
    if (changing && this.dirty && !await this.canLeave()) return false
    this.intent = intent
    this.showContent = Boolean(tab)
    this.tab = next
    this.writeHash()
    return true
  }

  async close() {
    if (this.dirty && !await this.canLeave()) return false
    this.clear()
    return true
  }

  clear() {
    this.tab = null
    this.intent = null
    this.showContent = false
    this.drafts.clear()
    this.dirty = false
    this.writeHash()
  }

  async readHash() {
    const tab = settingsTabFromHash(window.location.hash)
    const changed = tab ? await this.open(tab) : !this.tab || await this.close()
    if (!changed) this.writeHash()
  }

  private writeHash() {
    if (typeof window === 'undefined') return
    const url = new URL(window.location.href)
    if (this.tab) url.hash = `settings/${this.tab}`
    else if (url.hash.startsWith('#settings/')) url.hash = ''
    if (url.href !== window.location.href) replaceState(url, page.state)
  }
}
