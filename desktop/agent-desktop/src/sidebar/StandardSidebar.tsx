import { Tip } from '../components/ui/Tip'
import { UiSlot } from '../plugin/UiSlot'
import { setSidebarCollapsed } from '../shell/layout-prefs'
import { Mark } from './Mark'
import { ModeDock } from './ModeDock'
import { PluginSlot } from './PluginSlot'
import { SessionList } from './SessionList'
import { WorkspaceActions } from './WorkspaceActions'

export function StandardSidebar() {
  return (
    <UiSlot id="sidebar">
      <aside className="nav" aria-label="工作区">
        <Tip label="收起侧栏 · Ctrl+B">
          <button
            type="button"
            className="nav-collapse"
            aria-label="收起侧栏（Ctrl+B）"
            onClick={() => setSidebarCollapsed(true)}
          >
            <svg
              viewBox="0 0 16 16"
              width="13"
              height="13"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M10 3.5 5.5 8 10 12.5" />
            </svg>
          </button>
        </Tip>{' '}
        <UiSlot id="sidebar.mark">
          <Mark />
        </UiSlot>
        <span className="nav-rule" aria-hidden="true" />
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
