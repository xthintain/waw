/**
 * External UI state store for holographic stage scrim chat, contextual
 * popovers, and fullscreen workshops.
 *
 * Kept outside React context and reducers so reducers stay pure and both
 * keyboard/command handlers and native WebView occlusion guards can read or
 * mutate overlay state synchronously via `useSyncExternalStore`.
 */
export type ContextualPopover =
  'workspace' | 'capabilities' | 'wallpaper' | 'brand' | 'tasks' | null

export type FullscreenWorkshop =
  'workspace' | 'capabilities' | 'wallpaper' | 'tasks' | 'design-tree' | null

export type CapabilitiesTab = 'plugins' | 'tools' | 'skills' | 'modules' | 'workflows' | 'discover'

export type WorkspaceLayoutMode = 'popover' | 'sidebar'

const WORKSPACE_LAYOUT_KEY = 'waw:desktop:workspace-layout'

function readWorkspaceLayout(): WorkspaceLayoutMode {
  try {
    if (typeof localStorage === 'undefined') return 'popover'
    return localStorage.getItem(WORKSPACE_LAYOUT_KEY) === 'sidebar' ? 'sidebar' : 'popover'
  } catch {
    return 'popover'
  }
}

function writeWorkspaceLayout(mode: WorkspaceLayoutMode): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(WORKSPACE_LAYOUT_KEY, mode)
  } catch {
    /* ignore storage write failures */
  }
}

export type HolographicUiState = {
  /** 全息舞台（mode === 'focus'）上定格快照 + 暗化蒙版 + 居中展开聊天页是否打开 */
  scrimOpen: boolean
  /** 刚刚完成一次运行并自动展开了蒙版（用户可点蒙版或 × 切回全屏舞台） */
  scrimAutoFrozen: boolean
  /** 全屏舞台是否可恢复（曾在当前会话打开过 Stage 或有活动/就绪舞台面） */
  stageAvailable: boolean
  activePopover: ContextualPopover
  activeWorkshop: FullscreenWorkshop
  capabilitiesTab: CapabilitiesTab
  /** 在能力弹窗或中心内点开某个插件的行内设置 */
  pluginSettingsId: string | null
  /** Focus HUD（保留 focus.* 插件槽位的折叠抽屉） */
  focusHudOpen: boolean
  /** 工作区入口形态：浮动弹窗 或 常驻左侧栏 */
  workspaceLayout: WorkspaceLayoutMode
}

const INITIAL_STATE: HolographicUiState = {
  scrimOpen: false,
  scrimAutoFrozen: false,
  stageAvailable: false,
  activePopover: null,
  activeWorkshop: null,
  capabilitiesTab: 'plugins',
  pluginSettingsId: null,
  focusHudOpen: false,
  workspaceLayout: 'popover',
}

let state: HolographicUiState = { ...INITIAL_STATE, workspaceLayout: readWorkspaceLayout() }
let version = 0
const listeners = new Set<() => void>()

function emit(patch: Partial<HolographicUiState>): void {
  const keys = Object.keys(patch) as (keyof HolographicUiState)[]
  if (!keys.some((key) => !Object.is(state[key], patch[key]))) return
  state = { ...state, ...patch }
  version += 1
  for (const listener of listeners) listener()
}

export function subscribeHolographicUi(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getHolographicUiVersion(): number {
  return version
}

export function getHolographicUi(): HolographicUiState {
  return state
}

export function resetHolographicUi(): void {
  emit(INITIAL_STATE)
}

export function openPopover(popover: Exclude<ContextualPopover, null>): void {
  emit({
    activePopover: popover,
    ...(popover !== 'capabilities' ? { pluginSettingsId: null } : {}),
  })
}

export function togglePopover(popover: Exclude<ContextualPopover, null>): void {
  const next = state.activePopover === popover ? null : popover
  emit({
    activePopover: next,
    ...(next !== 'capabilities' ? { pluginSettingsId: null } : {}),
  })
}

export function closePopover(): void {
  emit({ activePopover: null, pluginSettingsId: null })
}

export function openWorkshop(
  workshop: Exclude<FullscreenWorkshop, null>,
  opts?: { capabilitiesTab?: CapabilitiesTab },
): void {
  emit({
    activeWorkshop: workshop,
    activePopover: null,
    ...(opts?.capabilitiesTab !== undefined ? { capabilitiesTab: opts.capabilitiesTab } : {}),
    ...(workshop !== 'capabilities' ? { pluginSettingsId: null } : {}),
  })
}

export function closeWorkshop(): void {
  emit({ activeWorkshop: null, pluginSettingsId: null })
}

export function setCapabilitiesTab(tab: CapabilitiesTab): void {
  emit({ capabilitiesTab: tab })
}

export function openPluginSettings(pluginId: string | null): void {
  emit({ pluginSettingsId: pluginId })
}

export function openScrimChat(autoFrozen = false): void {
  emit({ scrimOpen: true, scrimAutoFrozen: autoFrozen })
}

export function closeScrimChat(): void {
  emit({ scrimOpen: false, scrimAutoFrozen: false })
}

export function toggleScrimChat(): void {
  if (state.scrimOpen) {
    closeScrimChat()
  } else {
    openScrimChat(false)
  }
}

export function setStageAvailable(available: boolean): void {
  emit({ stageAvailable: available })
}

export function toggleFocusHud(): void {
  emit({ focusHudOpen: !state.focusHudOpen })
}

export function setFocusHudOpen(open: boolean): void {
  emit({ focusHudOpen: open })
}

export function setWorkspaceLayout(mode: WorkspaceLayoutMode): void {
  writeWorkspaceLayout(mode)
  emit({
    workspaceLayout: mode,
    ...(mode === 'sidebar' && state.activePopover === 'workspace' ? { activePopover: null } : {}),
  })
}

export function toggleWorkspaceLayout(): void {
  const next: WorkspaceLayoutMode = state.workspaceLayout === 'sidebar' ? 'popover' : 'sidebar'
  writeWorkspaceLayout(next)
  emit({
    workspaceLayout: next,
    activePopover: next === 'popover' ? 'workspace' : null,
  })
}

/**
 * Dismiss the topmost holographic/contextual layer on Esc.
 * Precedence: pluginSettingsId -> activeWorkshop -> activePopover -> scrimOpen.
 * Returns true if any layer was closed.
 */
export function dismissTopOverlay(): boolean {
  if (state.pluginSettingsId !== null) {
    const capabilitiesVisible =
      state.activePopover === 'capabilities' || state.activeWorkshop === 'capabilities'
    openPluginSettings(null)
    if (capabilitiesVisible) return true
  }
  if (state.activeWorkshop !== null) {
    closeWorkshop()
    return true
  }
  if (state.activePopover !== null) {
    closePopover()
    return true
  }
  if (state.scrimOpen) {
    closeScrimChat()
    return true
  }
  return false
}
