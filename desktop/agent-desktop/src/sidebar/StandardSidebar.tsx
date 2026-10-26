import { UiSlot } from '../plugin/UiSlot'
import { Mark } from './Mark'
import { ModeDock } from './ModeDock'
import { PluginSlot } from './PluginSlot'
import { SessionList } from './SessionList'
import { WorkspaceActions } from './WorkspaceActions'

export function StandardSidebar() {
  return (
    <UiSlot id="sidebar">
      <aside className="nav" aria-label="工作区">
        <UiSlot id="sidebar.mark">
          <Mark />
        </UiSlot>
        <UiSlot id="sidebar.plugin-slot">
          <PluginSlot />
        </UiSlot>
        <UiSlot id="sidebar.actions">
          <WorkspaceActions />
        </UiSlot>
        <SessionList />
        <UiSlot id="sidebar.mode-dock">
          <ModeDock />
        </UiSlot>
      </aside>
    </UiSlot>
  )
}
