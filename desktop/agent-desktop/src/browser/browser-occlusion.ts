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
}

export function browserOccluded(flags: BrowserOcclusionFlags): boolean {
  return (
    flags.dialog ||
    flags.palette ||
    flags.fullTree ||
    flags.parallel ||
    flags.taskPanel ||
    flags.pendingHitl ||
    flags.dialogRequest
  )
}
