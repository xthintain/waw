import { useDesktop } from '../store'
import { CreateIcon } from './CreateIcon'
import { OpenIcon } from './OpenIcon'
import { RemoteIcon } from './RemoteIcon'

export function WorkspaceActions() {
  const { dispatch } = useDesktop()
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
      <button
        type="button"
        aria-label="远程"
        title="远程"
        onClick={() => dispatch({ type: 'dialog', dialog: 'remote' })}
      >
        <RemoteIcon />
      </button>
    </div>
  )
}
