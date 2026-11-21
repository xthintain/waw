import { useSyncExternalStore, type ReactNode } from 'react'
import { renderOf, getSurfaces, subscribeSurfaces } from '../plugin/backend/surface-store'
import { Tip } from '../components/ui/Tip'
import { useDesktop } from '../store'
import { CreateIcon } from './CreateIcon'
import { OpenIcon } from './OpenIcon'
import { TreeIcon } from './TreeIcon'

export function WorkspaceActions() {
  const { dispatch } = useDesktop()
  const surfaces = useSyncExternalStore(subscribeSurfaces, getSurfaces, getSurfaces)
  const actions = surfaces.filter((item) => item.slot === 'action' && item.open)
  return (
    <div className="acts">
      <Tip label="打开本机目录">
        <button
          type="button"
          aria-label="打开本机目录"
          onClick={() => dispatch({ type: 'dialog', dialog: 'open' })}
        >
          <OpenIcon />
        </button>
      </Tip>
      <Tip label="创建项目">
        <button
          type="button"
          aria-label="创建项目"
          onClick={() => dispatch({ type: 'dialog', dialog: 'create' })}
        >
          <CreateIcon />
        </button>
      </Tip>
      <Tip label="工程树项目（.bdynd + Git + 网盘同步）">
        <button
          type="button"
          aria-label="工程树项目"
          onClick={() => dispatch({ type: 'dialog', dialog: 'tree' })}
        >
          <TreeIcon />
        </button>
      </Tip>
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
