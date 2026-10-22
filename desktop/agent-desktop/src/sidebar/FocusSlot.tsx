import { toolLabel } from '../fixtures'
import { useDesktop } from '../store'

export function FocusSlot() {
  const { session } = useDesktop()
  const slot = session.slot
  if (!slot) return <div className="slot" />
  const title = slot.kind === 'task' ? '任务' : toolLabel(slot.title)
  return (
    <div className="slot" data-running={slot.running ? 'true' : 'false'} aria-live="polite">
      <small>{title}</small>
      <p>{slot.description}</p>
    </div>
  )
}
