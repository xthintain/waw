import { GearIcon } from './GearIcon'
import { useDesktop } from '../store'
import type { Mode } from '../types'

export function ModeDock() {
  const { state, session, setMode, dispatch } = useDesktop()
  return (
    <div className="mode-dock">
      <div className="dock-row">
        <div className="modes" role="group" aria-label="模式">
          <ModeButton mode="standard" current={state.mode} onSelect={setMode} label="标准" />
          <ModeButton mode="focus" current={state.mode} onSelect={setMode} label="专注" />
        </div>
        <button
          type="button"
          className="dock-tasks"
          title="探索任务与后台 Run"
          aria-pressed={state.mode === 'standard' ? state.tasksPanelOpen : undefined}
          onClick={() => {
            // Standard mode docks the panel beside the conversation; focus
            // mode has no chat card, so it opens as a stage tab instead.
            if (state.mode === 'focus') {
              dispatch({ type: 'active-surface', sessionId: session.id, surface: 'tasks' })
              return
            }
            dispatch({ type: 'tasks-panel', open: !state.tasksPanelOpen })
          }}
        >
          任务
        </button>
        <button
          type="button"
          className="dock-gear"
          aria-label="打开设置"
          onClick={() => dispatch({ type: 'dialog', dialog: 'settings' })}
        >
          <GearIcon />
        </button>
      </div>
    </div>
  )
}

function ModeButton({
  mode,
  current,
  label,
  onSelect,
}: {
  mode: Mode
  current: Mode
  label: string
  onSelect: (mode: Mode) => void
}) {
  return (
    <button
      type="button"
      className={current === mode ? 'on' : undefined}
      onClick={() => onSelect(mode)}
    >
      {label}
    </button>
  )
}
