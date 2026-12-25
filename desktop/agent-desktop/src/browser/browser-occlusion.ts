/**
 * When the native browser child must be hidden.
 *
 * A Tauri child webview paints above the whole DOM, so any modal / HITL
 * approval / request dialog / gallery / command palette / full-screen tree /
 * parallel drawer / task panel over the pane would be covered or clickjacked
 * unless the child is explicitly hidden first.
 */
export type BrowserOcclusionFlags = {
  dialog: boolean
  palette: boolean
  fullTree: boolean
  parallel: boolean
  taskPanel: boolean
  pendingHitl: boolean
  dialogRequest: boolean
  scrimChat?: boolean
  contextualOverlay?: boolean
  fullscreenWorkshop?: boolean
}

export function browserOccluded(flags: BrowserOcclusionFlags): boolean {
  return Boolean(
    flags.dialog ||
    flags.palette ||
    flags.fullTree ||
    flags.parallel ||
    flags.taskPanel ||
    flags.pendingHitl ||
    flags.dialogRequest ||
    flags.scrimChat ||
    flags.contextualOverlay ||
    flags.fullscreenWorkshop,
  )
}
