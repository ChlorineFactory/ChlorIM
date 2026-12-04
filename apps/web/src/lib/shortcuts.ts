type Shortcut = {
  key: string
  label: string
  description: string
  alt?: boolean
  shift?: boolean
  mod?: boolean
}

export const shortcuts = {
  quickSwitch: { key: 'k', mod: true, label: '⌘K / Ctrl+K', description: '打开快速切换' },
  previous: { key: 'ArrowUp', alt: true, label: 'Alt+↑', description: '切换到上一个频道' },
  next: { key: 'ArrowDown', alt: true, label: 'Alt+↓', description: '切换到下一个频道' },
  previousUnread: { key: 'ArrowUp', alt: true, shift: true, label: 'Alt+Shift+↑', description: '切换到上一个未读频道' },
  nextUnread: { key: 'ArrowDown', alt: true, shift: true, label: 'Alt+Shift+↓', description: '切换到下一个未读频道' },
  escape: { key: 'Escape', label: 'Esc', description: '依次关闭浮层、右栏和引用回复' },
  help: { key: '?', label: '?', description: '打开快捷键帮助。输入时不触发' },
  selectPrevious: { key: 'ArrowUp', label: '↑', description: '选择上一个菜单或搜索结果' },
  selectNext: { key: 'ArrowDown', label: '↓', description: '选择下一个菜单或搜索结果' },
  select: { key: 'Enter', label: 'Enter', description: '打开选中的菜单项或搜索结果' },
  focusSettings: { key: '/', label: '/', description: '在桌面设置中心聚焦搜索框' },
  send: { key: 'Enter', label: 'Enter', description: '发送消息（开启「按 Enter 发送」时）' },
  sendWithModifier: { key: 'Enter', mod: true, label: 'Ctrl/⌘+Enter', description: '发送消息' },
  newline: { key: 'Enter', shift: true, label: 'Shift+Enter', description: '输入换行。关闭「按 Enter 发送」时也可直接按 Enter' },
  slash: { key: '/', label: '/', description: '在输入框查找命令和 Skill 模板' },
  mention: { key: '@', label: '@', description: '在输入框提及成员或 Bot' },
} satisfies Record<string, Shortcut>

export function matchesShortcut(event: KeyboardEvent, shortcut: Shortcut) {
  return event.key.toLowerCase() === shortcut.key.toLowerCase()
    && event.altKey === Boolean(shortcut.alt)
    && (event.ctrlKey || event.metaKey) === Boolean(shortcut.mod)
    && (shortcut.key === '?' || event.shiftKey === Boolean(shortcut.shift))
}

export function isEditingTarget(target: EventTarget | null) {
  return target instanceof Element && Boolean(target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'))
}
