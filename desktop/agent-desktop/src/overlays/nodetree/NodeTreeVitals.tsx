/**
 * The vitals rail: where the tree is, and whether the snapshots have left the
 * machine — read as shapes rather than a sentence.
 *
 * Left: the HEAD badge (sequence number inside a ring; the ring spins while a
 * snapshot/restore owns the project). Middle: one bar per branch, its height
 * proportional to that branch's node count, the checked-out branch raised.
 * Right: the sync orb — binding on the rim, queued uploads as orbiting dots,
 * a retry as a countdown arc. Words appear only when the rail is expanded.
 *
 * The rail is a viewer of `tree-vitals` (netdisk status) and the caller's node
 * list; it owns nothing but the expanded/collapsed flag.
 */
import { useEffect, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { getNetdiskState, subscribeNetdisk, syncNow } from '../../agent/netdisk-store'
import {
  getVitalsVersion,
  refreshVitals,
  subscribeVitals,
  vitalsState,
  watchVitals,
} from '../../agent/tree-vitals'
import type { TuiTimelineNode } from '../../agent/tui-types'
import { Icon } from '../../components/ui/Icon'
import { Tip } from '../../components/ui/Tip'
import { demoSyncVitals } from '../../fixtures'
import {
  deriveBranchBars,
  deriveSyncVitals,
  summarizeNodes,
  type SyncVitals,
} from '../../lib/tree-vitals-status'
import { useNow } from '../../lib/use-now'

const ORB_RADIUS = 11
const ORB_CIRCUMFERENCE = 2 * Math.PI * ORB_RADIUS

type Props = {
  projectId: string
  location: string
  nodes: TuiTimelineNode[]
  checkoutId: string
  busy: boolean
  available: boolean
  demo: boolean
  onSelectHead: () => void
  onSelectBranch: (branch: string) => void
}

export function NodeTreeVitals(props: Props) {
  const { projectId, location, nodes, checkoutId, busy, available, demo } = props
  useSyncExternalStore(subscribeVitals, getVitalsVersion, getVitalsVersion)

  useEffect(() => {
    if (demo || !location.trim()) return
    return watchVitals(projectId, location)
  }, [demo, projectId, location])

  const entry = vitalsState(projectId)
  // Only a retry has a countdown to draw; queued/idle/signed-out states read
  // the clock once and do not re-render every second.
  const backingOff =
    (entry?.status?.sync?.pending ?? 0) > 0 && Boolean(entry?.status?.sync?.syncDiagnostic)
  const now = useNow(demo || backingOff ? 1_000 : 0)
  const sync: SyncVitals = demo ? demoSyncVitals(now) : deriveSyncVitals(entry?.status ?? null, now)

  const { bars, overflow } = deriveBranchBars(nodes, checkoutId)
  const summary = summarizeNodes(nodes)
  const head = nodes.find((node) => node.id === checkoutId)
  const maxCount = bars.reduce((max, bar) => Math.max(max, bar.count), 1)
  const [open, setOpen] = useState(false)

  const ringState = !available ? 'off' : busy ? 'busy' : head ? 'on' : 'empty'

  return (
    <>
      <div className="nodetree-vitals" data-sync={sync.phase} role="group" aria-label={sync.label}>
        <button
          type="button"
          className="nodetree-vitals-badge"
          data-state={ringState}
          title={head ? `HEAD #${head.seq} · ${head.branch}` : '时间线还没有节点'}
          aria-label={head ? `选中 HEAD 节点 #${head.seq}` : '时间线还没有节点'}
          onClick={props.onSelectHead}
        >
          <i className="nodetree-vitals-ring" aria-hidden />
          <b className="nodetree-vitals-seq">{head ? head.seq : '–'}</b>
        </button>

        <div className="nodetree-vitals-bars" data-empty={bars.length === 0} aria-label="分支">
          {bars.map((bar) => (
            <button
              key={bar.branch}
              type="button"
              className="nodetree-vitals-bar"
              data-head={bar.head || undefined}
              style={{ '--h': `${6 + Math.round(16 * (bar.count / maxCount))}px` } as CSSProperties}
              title={`${bar.branch} · ${bar.count} 个节点`}
              aria-label={`${bar.branch}，${bar.count} 个节点${bar.head ? '，当前检出' : ''}`}
              onClick={() => props.onSelectBranch(bar.branch)}
            />
          ))}
          {overflow > 0 ? (
            <i
              className="nodetree-vitals-more"
              title={`另有 ${overflow} 个分支`}
              aria-label={`另有 ${overflow} 个分支`}
            />
          ) : null}
        </div>

        <button
          type="button"
          className="nodetree-vitals-orb"
          data-phase={sync.phase}
          aria-expanded={open}
          aria-label={`${sync.label}。展开明细`}
          title={sync.label}
          onClick={() => setOpen((value) => !value)}
        >
          <SyncOrb sync={sync} />
          {sync.pending > 0 ? (
            <span className="nodetree-vitals-count" aria-hidden>
              {sync.pending}
            </span>
          ) : null}
        </button>
      </div>

      {open ? (
        <VitalsSheet
          projectId={projectId}
          location={location}
          nodes={nodes}
          head={head}
          summary={summary}
          sync={sync}
          demo={demo}
        />
      ) : null}
    </>
  )
}

function SyncOrb({ sync }: { sync: SyncVitals }) {
  const { phase, pending, retryInMs, attempt } = sync
  const dots = Math.min(pending, 4)
  // The Go scheduler backs off 2^(attempt-1) seconds (1→128); normalising the
  // countdown by that expected window makes the arc mean "how much of this
  // wait is left", not just a number that happens to shrink.
  const window = Math.min(128, 2 ** Math.max(0, attempt - 1)) * 1_000
  const fraction = window > 0 ? Math.max(0, Math.min(1, retryInMs / window)) : 0

  return (
    <svg className="nodetree-orb-svg" viewBox="0 0 30 30" width="30" height="30" aria-hidden>
      <circle
        className="nodetree-orb-rim"
        cx="15"
        cy="15"
        r={ORB_RADIUS}
        fill="none"
        strokeWidth="1.6"
      />
      {phase === 'retrying' ? (
        <circle
          className="nodetree-orb-arc"
          cx="15"
          cy="15"
          r={ORB_RADIUS}
          fill="none"
          strokeWidth="2.2"
          strokeLinecap="round"
          transform="rotate(-90 15 15)"
          strokeDasharray={`${ORB_CIRCUMFERENCE * fraction} ${ORB_CIRCUMFERENCE}`}
        />
      ) : null}
      {phase === 'queued' ? (
        <g className="nodetree-orb-orbit">
          {Array.from({ length: dots }, (_, index) => {
            const angle = (index / dots) * Math.PI * 2 - Math.PI / 2
            return (
              <circle
                key={index}
                className="nodetree-orb-dot"
                cx={15 + Math.cos(angle) * ORB_RADIUS}
                cy={15 + Math.sin(angle) * ORB_RADIUS}
                r="1.9"
              />
            )
          })}
        </g>
      ) : null}
      {phase === 'synced' ? <circle className="nodetree-orb-core" cx="15" cy="15" r="3.2" /> : null}
      {phase === 'failed' ? (
        <path
          className="nodetree-orb-break"
          d="M15 6.5 L15 13 M15 17 L15 23.5"
          strokeLinecap="round"
        />
      ) : null}
    </svg>
  )
}

function VitalsSheet({
  projectId,
  location,
  nodes,
  head,
  summary,
  sync,
  demo,
}: {
  projectId: string
  location: string
  nodes: TuiTimelineNode[]
  head: TuiTimelineNode | undefined
  summary: ReturnType<typeof summarizeNodes>
  sync: SyncVitals
  demo: boolean
}) {
  const netdisk = useSyncExternalStore(subscribeNetdisk, getNetdiskState, getNetdiskState)
  const canSync =
    !demo && sync.phase !== 'unsupported' && sync.phase !== 'unknown' && sync.phase !== 'signed-out'
  const working = netdisk.busy === 'sync'
  // syncNow refreshes the settings-side store; the rail keeps its own read.
  const refresh = () => void refreshVitals(projectId, location)

  const runSync = async () => {
    await syncNow({ location, treeProjectId: projectId })
    refresh()
  }

  return (
    <section className="nodetree-vitals-sheet" aria-label="状态明细">
      <div className="nodetree-vitals-line">
        <span className="nodetree-vitals-stats">
          <span className="nodetree-vitals-stat" title={`${summary.total} 个节点`}>
            <Icon name="tree" size={11} />
            {summary.total}
          </span>
          <span className="nodetree-vitals-stat" title={`${summary.branches} 个分支`}>
            <Icon name="branch" size={11} />
            {summary.branches}
          </span>
          <span className="nodetree-vitals-stat" title={`${summary.forks} 个分叉`}>
            <Icon name="fork" size={11} />
            {summary.forks}
          </span>
        </span>
        <span className="nodetree-vitals-dim">
          {head ? `HEAD #${head.seq} · ${head.branch}` : '还没有节点'}
        </span>
      </div>
      <div className="nodetree-vitals-line" data-phase={sync.phase}>
        <span>{sync.label}</span>
        <span className="nodetree-vitals-dim">
          {sync.bound ? `已绑定「${sync.projectName}」` : '尚未绑定网盘项目'}
        </span>
      </div>
      {sync.pending > 0 ? (
        <div className="nodetree-vitals-line">
          <span className="nodetree-vitals-stat" title={`待上传 ${sync.pending} 个快照`}>
            <Icon name="upload" size={11} />
            {sync.pending}
          </span>
          <span className="nodetree-vitals-dim">
            {sync.commitShort ? `commit ${sync.commitShort}` : ''}
            {sync.retryInMs > 0 ? ` · ${Math.ceil(sync.retryInMs / 1000)}s 后重试` : ''}
          </span>
        </div>
      ) : null}
      {sync.diagnostic ? <p className="nodetree-vitals-diag">{sync.diagnostic}</p> : null}
      {sync.phase === 'signed-out' ? (
        <p className="nodetree-vitals-hint">在设置 → 百度网盘登录后，本地排队的快照会自动上传。</p>
      ) : null}
      {netdisk.error ? (
        <p className="nodetree-vitals-diag">{netdisk.error}</p>
      ) : netdisk.message && !sync.diagnostic ? (
        <p className="nodetree-vitals-hint">{netdisk.message}</p>
      ) : null}
      <div className="nodetree-vitals-actions">
        <Tip label={working ? '正在同步…' : '立即同步'}>
          <button
            type="button"
            className="nodetree-vitals-action"
            aria-label={working ? '正在同步' : '立即同步'}
            disabled={!canSync || working || nodes.length === 0}
            onClick={() => void runSync()}
          >
            <Icon name={working ? 'retry' : 'upload'} size={12} />
          </button>
        </Tip>
        <Tip label="刷新状态">
          <button
            type="button"
            className="nodetree-vitals-action"
            aria-label="刷新状态"
            disabled={demo}
            onClick={refresh}
          >
            <Icon name="retry" size={12} />
          </button>
        </Tip>
      </div>
    </section>
  )
}
