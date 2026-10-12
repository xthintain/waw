import { useDesktop } from '../store'
import type { Mode } from '../types'

export function ModeDock() {
  const { state, setMode } = useDesktop()
  return (
    <div className="mode-dock">
      <div className="modes" role="group" aria-label="模式">
        <ModeButton mode="standard" current={state.mode} onSelect={setMode} label="标准" />
        <ModeButton mode="focus" current={state.mode} onSelect={setMode} label="专注" />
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
