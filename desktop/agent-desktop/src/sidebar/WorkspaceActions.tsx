import { useSyncExternalStore, type ReactNode } from 'react'
import { renderOf, getSurfaces, subscribeSurfaces } from '../plugin/backend/surface-store'
import { useDesktop } from '../store'
import { CreateIcon } from './CreateIcon'
import { OpenIcon } from './OpenIcon'

export function WorkspaceActions() {
  const { dispatch } = useDesktop()
  const surfaces = useSyncExternalStore(subscribeSurfaces, getSurfaces, getSurfaces)
  const actions = surfaces.filter((item) => item.slot === 'action' && item.open)
  return (
    <div className="acts">
      <button
        type="button"
        aria-label="打开"
        title="打开"
        onClick={() => dispatch({ type: 'dialog', dialog: 'open' })}
      >
        <OpenIcon />
      </button>
      <button
        type="button"
        aria-label="创建项目"
        title="创建项目"
        onClick={() => dispatch({ type: 'dialog', dialog: 'create' })}
      >
        <CreateIcon />
      </button>
      {actions.map((surface) => {
        const render = renderOf(surface.uiId)
        if (!render) return null
        let node: ReactNode = null
        try {
          node = render({
            lifecycle: surface.lifecycle,
            pids: surface.pids,
            close: () => undefined,
          })
        } catch {
          return null
        }
        return <span key={surface.uiId}>{node}</span>
      })}
    </div>
  )
}
