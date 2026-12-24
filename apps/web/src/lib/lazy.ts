import type { Component } from 'svelte'
import type { RightPanelMode } from '$lib/stores/workspace.svelte'
import type { SettingsTab } from '$lib/settings-registry'

/**
 * 首屏分包：这些重型视图只在真正打开时才加载。
 * 这里的 import() 全部是动态导入，Vite 会据此切分 chunk；
 * 预热（warm）只解析模块，不实例化组件，因此不会触发副作用。
 */

/** 动态组件注册表：props 由调用方按面板传入，故使用宽松 props 类型。 */
type AnyComponent = Component<any>
type PanelModule = { default: AnyComponent }

type Lazy<T> = (tick?: number) => Promise<T>

/**
 * 记忆化动态导入：同一模块只解析一次，重复打开无需再次等待。
 * 解析失败会清空缓存，配合 tick 递增即可重试。
 * 读取 tick 是为了让 {#await} 在重试计数变化时重新求值。
 */
function lazy<T>(loader: () => Promise<T>): Lazy<T> {
  let pending: Promise<T> | undefined
  return (tick = 0) => {
    void tick
    if (!pending) pending = loader().catch((error: unknown) => { pending = undefined; throw error })
    return pending
  }
}

/* ---- 顶层重型视图 ---- */
export const loadDeviceCenter = lazy(() => import('$lib/dialogs/DeviceCenter.svelte'))
export const loadSettingsCenter = lazy(() => import('$lib/dialogs/SettingsCenter.svelte'))
export const loadSearchModal = lazy(() => import('$lib/components/SearchModal.svelte'))
export const loadQuickSwitcher = lazy(() => import('$lib/components/QuickSwitcher.svelte'))
export const loadShortcutsHelp = lazy(() => import('$lib/components/ShortcutsHelp.svelte'))
export const loadForwardModal = lazy(() => import('$lib/components/ForwardModal.svelte'))
export const loadPollModal = lazy(() => import('$lib/components/PollModal.svelte'))
export const loadImageLightbox = lazy(() => import('$lib/components/ImageLightbox.svelte'))

/* ---- 右侧工作台抽屉 ---- */
export const loadCodeDrawer = lazy(() => import('$lib/components/CodeDrawer.svelte') as Promise<PanelModule>)
export const loadGitDiffDrawer = lazy(() => import('$lib/components/GitDiffDrawer.svelte') as Promise<PanelModule>)
export const loadTerminalDrawer = lazy(() => import('$lib/components/TerminalDrawer.svelte') as Promise<PanelModule>)
export const loadMemoryDrawer = lazy(() => import('$lib/components/MemoryDrawer.svelte') as Promise<PanelModule>)
export const loadArtifactDrawer = lazy(() => import('$lib/components/ArtifactDrawer.svelte') as Promise<PanelModule>)
export const loadInboxDrawer = lazy(() => import('$lib/components/InboxDrawer.svelte') as Promise<PanelModule>)

const workbenchLoaders: Partial<Record<RightPanelMode, Lazy<PanelModule>>> = {
  code: loadCodeDrawer,
  git: loadGitDiffDrawer,
  terminal: loadTerminalDrawer,
  memory: loadMemoryDrawer,
  artifacts: loadArtifactDrawer,
  inbox: loadInboxDrawer,
}

export function loadWorkbench(mode: RightPanelMode, tick = 0): Promise<PanelModule> | null {
  const loader = workbenchLoaders[mode]
  return loader ? loader(tick) : null
}

/* ---- 设置面板（按 tab 细分） ---- */
const panelLoaders: Record<SettingsTab, Lazy<PanelModule>> = {
  profile: lazy(() => import('$lib/dialogs/Profile.svelte') as Promise<PanelModule>),
  security: lazy(() => import('$lib/dialogs/Security.svelte') as Promise<PanelModule>),
  appearance: lazy(() => import('$lib/dialogs/Appearance.svelte') as Promise<PanelModule>),
  notifications: lazy(() => import('$lib/dialogs/Notifications.svelte') as Promise<PanelModule>),
  bots: lazy(() => import('$lib/dialogs/Bots.svelte') as Promise<PanelModule>),
  providers: lazy(() => import('$lib/dialogs/Providers.svelte') as Promise<PanelModule>),
  members: lazy(() => import('$lib/dialogs/MembersInvites.svelte') as Promise<PanelModule>),
  bridge: lazy(() => import('$lib/dialogs/BridgeGuide.svelte') as Promise<PanelModule>),
  automations: lazy(() => import('$lib/dialogs/Automations.svelte') as Promise<PanelModule>),
  ops: lazy(() => import('$lib/dialogs/OpsMonitor.svelte') as Promise<PanelModule>),
  skills: lazy(() => import('$lib/dialogs/Skills.svelte') as Promise<PanelModule>),
  usage: lazy(() => import('$lib/dialogs/Usage.svelte') as Promise<PanelModule>),
  im_bridges: lazy(() => import('$lib/dialogs/ImBridges.svelte') as Promise<PanelModule>),
  roles: lazy(() => import('$lib/dialogs/Permissions.svelte') as Promise<PanelModule>),
}

export function loadSettingsPanel(tab: SettingsTab, tick = 0): Promise<PanelModule> {
  return panelLoaders[tab](tick)
}

/* ---- 预热 ---- */
export function warm(...loaders: Array<() => Promise<unknown>>) {
  for (const loader of loaders) void loader().catch(() => {})
}

/** 空闲时预热，保证首次打开不比静态引入更慢。 */
export function warmIdle(loaders: Array<() => Promise<unknown>>) {
  const run = () => warm(...loaders)
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 2500 })
  else setTimeout(run, 600)
}

export const idlePrefetch: Array<() => Promise<unknown>> = [
  loadSettingsCenter,
  loadSearchModal,
  loadCodeDrawer,
  loadGitDiffDrawer,
  loadTerminalDrawer,
  loadMemoryDrawer,
  loadArtifactDrawer,
  loadInboxDrawer,
]
