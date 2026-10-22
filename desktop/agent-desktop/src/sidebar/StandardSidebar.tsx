import { Mark } from './Mark'
import { ModeDock } from './ModeDock'
import { PluginSlot } from './PluginSlot'
import { SessionList } from './SessionList'
import { WorkspaceActions } from './WorkspaceActions'

export function StandardSidebar() {
  return (
    <aside className="nav" aria-label="工作区">
      <Mark />
      <PluginSlot />
      <WorkspaceActions />
      <SessionList />
      <ModeDock />
    </aside>
  )
}
