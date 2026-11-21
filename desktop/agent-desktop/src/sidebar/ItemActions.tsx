import { Tip } from '../components/ui/Tip'

type ItemActionsProps = {
  pinned: boolean
  archived: boolean
  onRename: () => void
  onPin: () => void
  onArchive: () => void
  onDelete: () => void
  /** 项目工作区：新增对话（会话行不传） */
  onNewChat?: () => void
  /** 本地项目：转为工程树（`.bdynd` + Git + 首快照） */
  onConvertTree?: () => void
  /** 工程树项目：打开节点树页面 */
  onNodeTree?: () => void
}

export function ItemActions({
  pinned,
  archived,
  onRename,
  onPin,
  onArchive,
  onDelete,
  onNewChat,
  onConvertTree,
  onNodeTree,
}: ItemActionsProps) {
  return (
    <span
      className={onNewChat ? 'item-acts with-new' : 'item-acts'}
      onClick={(event) => event.stopPropagation()}
    >
      {onConvertTree ? (
        <Tip label="转为工程树：初始化 .bdynd、Git 历史与首个快照">
          <button
            type="button"
            className="tree-convert"
            aria-label="转为工程树"
            onClick={onConvertTree}
          >
            <TreeIcon />
          </button>
        </Tip>
      ) : null}
      {onNodeTree ? (
        <Tip label="节点树">
          <button type="button" className="node-tree" aria-label="节点树" onClick={onNodeTree}>
            <TreeIcon />
          </button>
        </Tip>
      ) : null}
      {onNewChat ? (
        <Tip label="新增对话">
          <button type="button" className="new-chat" aria-label="新增对话" onClick={onNewChat}>
            <NewChatIcon />
          </button>
        </Tip>
      ) : null}
      <Tip label="重命名">
        <button type="button" aria-label="重命名" onClick={onRename}>
          <RenameIcon />
        </button>
      </Tip>
      <Tip label={pinned ? '取消置顶' : '置顶'}>
        <button
          type="button"
          className={pinned ? 'on' : undefined}
          aria-label={pinned ? '取消置顶' : '置顶'}
          onClick={onPin}
        >
          <PinIcon filled={pinned} />
        </button>
      </Tip>
      <Tip label={archived ? '取消归档' : '归档'}>
        <button
          type="button"
          className={archived ? 'on' : undefined}
          aria-label={archived ? '取消归档' : '归档'}
          onClick={onArchive}
        >
          <ArchiveIcon />
        </button>
      </Tip>
      <Tip label="删除">
        <button type="button" className="danger" aria-label="删除" onClick={onDelete}>
          <TrashIcon />
        </button>
      </Tip>
    </span>
  )
}

function NewChatIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
    >
      <path d="M3.2 11.2 3.2 4.2A1.4 1.4 0 0 1 4.6 2.8h6.8A1.4 1.4 0 0 1 12.8 4.2v4.4A1.4 1.4 0 0 1 11.4 10H6.2z" />
      <path d="M8 5.2v3.6M6.2 7h3.6" />
    </svg>
  )
}

/** A branch with a node on it: the engineering tree's own mark. */
function TreeIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
    >
      <circle cx="4.4" cy="3.6" r="1.5" />
      <circle cx="4.4" cy="12.4" r="1.5" />
      <circle cx="11.6" cy="8" r="1.5" />
      <path d="M4.4 5.1v5.8" />
      <path d="M5.9 8h4.2" />
    </svg>
  )
}

function RenameIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M9.8 2.6 13.4 6.2 6.4 13.2 2.8 13.6 3.2 10z" />
      <path d="M8.4 4 12 7.6" />
    </svg>
  )
}

function PinIcon({ filled }: { filled: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill={filled ? 'currentColor' : 'none'}>
      <path
        d="M8.8 2.2 13.8 7.2 11.5 8.4 9.6 13.2 7.4 11 4.8 13.6 2.4 11.2 5 8.6 2.8 6.4 7.6 4.5z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ArchiveIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
    >
      <rect x="2" y="2.5" width="12" height="3.2" rx="0.8" />
      <path d="M3.2 5.7V13a1 1 0 0 0 1 1h7.6a1 1 0 0 0 1-1V5.7" />
      <path d="M6.2 8.4h3.6" />
    </svg>
  )
}

function TrashIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
    >
      <path d="M3.2 4.2h9.6M6.2 4.2V3a1 1 0 0 1 1-1h1.6a1 1 0 0 1 1 1v1.2" />
      <path d="M4.4 4.2 5 13a1 1 0 0 0 1 0.9h4a1 1 0 0 0 1-.9l.6-8.8" />
    </svg>
  )
}
