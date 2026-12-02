/**
 * Focus mode's resting homepage: a flat, typographic overview of the active
 * project's architecture, core modules, and live workspace state.
 *
 * Keeps chrome minimal — no heavy cards, no baked-in glass blur — and reads
 * real data from the desktop store and local engineering tree so it stays
 * grounded for any project, not only WAW itself.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { openNodeTreeWithBranches } from '../../agent/tree-branch'
import {
  getTreeVersion,
  loadTree,
  subscribeTree,
  treeState,
} from '../../agent/tree-store'
import { hasLocalWorkspace, projectKindLabel } from '../../lib/project-kind'
import { useDesktop } from '../../store'
import type { FileChange, Project } from '../../types'

type ArchLayer = {
  index: string
  name: string
  path: string
  role: string
}

const WAW_LAYERS: ArchLayer[] = [
  {
    index: '01',
    name: '客户端层',
    path: 'desktop/agent-desktop · web',
    role: 'React + Vite 桌面与 Web 交互界面、专注舞台与插件宿主',
  },
  {
    index: '02',
    name: '宿主与代理内核',
    path: 'tui · packages/plan-core',
    role: '会话流、工具编排、补丁账本与上下文压缩调度',
  },
  {
    index: '03',
    name: '工程树与原生层',
    path: 'native/bdy-core · packages/shared-types',
    role: '快照时间线、Git 指针映射、工作树校验与跨端契约',
  },
]

const WAW_MODULES: Array<{ path: string; note: string }> = [
  { path: 'desktop/agent-desktop', note: 'Tauri 2 / Vite 桌面端与专注模式舞台' },
  { path: 'tui', note: '本地代理宿主、工具执行器与节点树服务' },
  { path: 'native/bdy-core', note: 'Go 工程树内核、快照存储与只读保护' },
  { path: 'packages/shared-types', note: '跨端事件流、工具钩子与协议类型定义' },
]

function isWawProject(project: Project | undefined): boolean {
  if (!project) return false
  const haystack = `${project.name} ${project.location}`.toLowerCase()
  return /(^|[^a-z0-9])waw([^a-z0-9]|$)/.test(haystack)
}

export function FocusOverviewSurface() {
  const { state, session, dispatch } = useDesktop()
  useSyncExternalStore(subscribeTree, getTreeVersion, getTreeVersion)

  const project = state.projects.find((item) => item.id === session.projectId)
  const localEligible = project ? hasLocalWorkspace(project) : false
  const tree = project ? treeState(project.id) : null

  useEffect(() => {
    if (!project || !localEligible || !tree || tree.loaded || tree.loading) return
    void loadTree(project.id, project.location)
  }, [project, localEligible, tree])

  const headNode = useMemo(() => {
    if (!tree || tree.nodes.length === 0) return null
    return tree.nodes.find((node) => node.id === tree.checkoutId) ?? tree.nodes[0] ?? null
  }, [tree])

  const snapshotCount = useMemo(
    () => (tree ? tree.nodes.filter((node) => node.kind === 'native').length : 0),
    [tree],
  )

  const { toolCount, recentChanges } = useMemo(() => {
    let tools = 0
    const byPath = new Map<string, FileChange>()
    for (const message of session.messages) {
      tools += message.tools.length
      for (const change of message.changes ?? []) {
        byPath.set(change.path, change)
      }
    }
    return {
      toolCount: tools,
      recentChanges: [...byPath.values()].slice(-6).reverse(),
    }
  }, [session.messages])

  const waw = isWawProject(project)
  const layers: ArchLayer[] = waw
    ? WAW_LAYERS
    : [
        {
          index: '01',
          name: '交互界面',
          path: 'Focus · Standard',
          role: '左侧专注对话轨与右侧只读舞台联动',
        },
        {
          index: '02',
          name: '代理会话',
          path: session.modelId || '默认模型',
          role:
            toolCount > 0
              ? `当前对话已执行 ${toolCount} 次工具调用`
              : '等待指令输入，工具执行与补丁变更将自动聚焦',
        },
        {
          index: '03',
          name: '工作区树',
          path: project?.name || '未绑定目录',
          role: headNode
            ? `分支 ${headNode.branch} · HEAD #${headNode.seq}`
            : projectKindLabel(project?.kind ?? 'local'),
        },
      ]

  const diffReady = session.readySurfaces.includes('diff')

  return (
    <div className="overview-pane">
      <header className="overview-head">
        <h1 className="overview-title">{project?.name || '当前工作区'}</h1>
        <p className="overview-meta">
          <span>{projectKindLabel(project?.kind ?? 'local')}</span>
          {headNode ? (
            <>
              <span className="overview-sep" aria-hidden>
                ·
              </span>
              <span>分支 {headNode.branch}</span>
              <span className="overview-sep" aria-hidden>
                ·
              </span>
              <span>HEAD #{headNode.seq}</span>
            </>
          ) : null}
          {project?.location ? (
            <>
              <span className="overview-sep" aria-hidden>
                ·
              </span>
              <span className="overview-path" title={project.location}>
                {project.location}
              </span>
            </>
          ) : null}
        </p>
      </header>

      <section className="overview-section" aria-label="系统架构">
        <h2 className="overview-kicker">系统架构</h2>
        <ol className="overview-arch">
          {layers.map((layer) => (
            <li key={layer.index} className="overview-node">
              <div className="overview-node-top">
                <span className="overview-node-idx">{layer.index}</span>
                <strong className="overview-node-name">{layer.name}</strong>
              </div>
              <code className="overview-node-path">{layer.path}</code>
              <p className="overview-node-role">{layer.role}</p>
            </li>
          ))}
        </ol>
      </section>

      <hr className="overview-rule" />

      <div className="overview-columns">
        <section className="overview-col" aria-label={recentChanges.length > 0 ? '近期改动' : '核心模块'}>
          <h2 className="overview-kicker">
            {recentChanges.length > 0 ? '近期改动文件' : waw ? '核心模块目录' : '工作区摘要'}
          </h2>
          {recentChanges.length > 0 ? (
            <ul className="overview-list">
              {recentChanges.map((file) => (
                <li key={file.path} className="overview-row">
                  <code className="overview-row-key" title={file.path}>
                    {file.path}
                  </code>
                  <span className="overview-row-delta">
                    {file.unknown ? (
                      '已写入'
                    ) : (
                      <>
                        <em className="overview-plus">+{file.added}</em>
                        <em className="overview-minus">−{file.removed}</em>
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          ) : waw ? (
            <ul className="overview-list">
              {WAW_MODULES.map((mod) => (
                <li key={mod.path} className="overview-row">
                  <code className="overview-row-key">{mod.path}</code>
                  <span className="overview-row-note">{mod.note}</span>
                </li>
              ))}
            </ul>
          ) : (
            <ul className="overview-list">
              <li className="overview-row">
                <span className="overview-row-key">当前会话</span>
                <span className="overview-row-note">{session.title || '新对话'}</span>
              </li>
              <li className="overview-row">
                <span className="overview-row-key">工具调用</span>
                <span className="overview-row-note">{toolCount} 次</span>
              </li>
              <li className="overview-row">
                <span className="overview-row-key">工作区路径</span>
                <span className="overview-row-note">{project?.location || '未设置'}</span>
              </li>
            </ul>
          )}
        </section>

        <section className="overview-col" aria-label="工作区状态">
          <h2 className="overview-kicker">工作区状态</h2>
          <dl className="overview-stats">
            <div className="overview-stat">
              <dt>当前节点</dt>
              <dd>
                {headNode
                  ? `#${headNode.seq} ${headNode.message || headNode.branch}`
                  : localEligible
                    ? tree?.loading
                      ? '正在读取节点树…'
                      : '暂无快照节点'
                    : '未启用工程树'}
              </dd>
            </div>
            <div className="overview-stat">
              <dt>本地快照</dt>
              <dd>{snapshotCount > 0 ? `${snapshotCount} 个节点` : '0 个节点'}</dd>
            </div>
            <div className="overview-stat">
              <dt>控制台记录</dt>
              <dd>{toolCount > 0 ? `${toolCount} 条执行记录` : '空闲'}</dd>
            </div>
          </dl>

          <div className="overview-links">
            {project && localEligible ? (
              <button
                type="button"
                className="overview-link"
                onClick={() => openNodeTreeWithBranches(project.id)}
              >
                打开节点树 →
              </button>
            ) : null}
            {diffReady ? (
              <button
                type="button"
                className="overview-link"
                onClick={() =>
                  dispatch({ type: 'active-surface', sessionId: session.id, surface: 'diff' })
                }
              >
                查看代码更改 →
              </button>
            ) : null}
            <button
              type="button"
              className="overview-link"
              onClick={() =>
                dispatch({ type: 'active-surface', sessionId: session.id, surface: 'console' })
              }
            >
              进入控制台 →
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}
