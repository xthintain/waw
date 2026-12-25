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
import { getNetdiskLocation, getNetdiskState, subscribeNetdisk } from '../../agent/netdisk-store'
import {
  getVitalsVersion,
  refreshVitals,
  subscribeVitals,
  vitalsState,
  watchVitals,
} from '../../agent/tree-vitals'
import type { TuiNetdiskStatus, TuiTimelineNode } from '../../agent/tui-types'
import { Icon } from '../../components/ui/Icon'
import { NetdiskPanel } from '../../components/settings/NetdiskPanel'
import { demoSyncVitals } from '../../fixtures'
import { REMOTE_LABEL, remoteStatesByBranch } from '../../lib/tree-remote-status'
import {
  deriveBranchBars,
  deriveSyncVitals,
  summarizeNodes,
  type SyncVitals,
} from '../../lib/tree-vitals-status'
import { useNow } from '../../lib/use-now'
import { UiSlot } from '../../plugin/UiSlot'
import { NodeTreeSync } from './NodeTreeSync'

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
  const netdisk = useSyncExternalStore(subscribeNetdisk, getNetdiskState, getNetdiskState)
  // Only a retry has a countdown to draw; queued/idle/signed-out states read
  // the clock once and do not re-render every second.
  const backingOff =
    (entry?.status?.sync?.pending ?? 0) > 0 && Boolean(entry?.status?.sync?.syncDiagnostic)
  const now = useNow(demo || backingOff ? 1_000 : 0)
  const sync: SyncVitals = demo ? demoSyncVitals(now) : deriveSyncVitals(entry?.status ?? null, now)
  const remoteStates =
    getNetdiskLocation() === location
      ? remoteStatesByBranch(netdisk.verifyReport)
      : remoteStatesByBranch(null)

  const { bars, overflow } = deriveBranchBars(nodes, checkoutId)
  const summary = summarizeNodes(nodes)
  const head = nodes.find((node) => node.id === checkoutId)
  const maxCount = bars.reduce((max, bar) => Math.max(max, bar.count), 1)
  const [open, setOpen] = useState(false)

  const ringState = !available ? 'off' : busy ? 'busy' : head ? 'on' : 'empty'
  const status = entry?.status ?? null
  const needsLogin =
    !demo && (sync.phase === 'signed-out' || (status !== null && !status.token?.valid))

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
          {bars.map((bar) => {
            const remote = remoteStates.get(bar.branch)
            const remoteNote = remote ? ` · ${REMOTE_LABEL[remote]}` : ''
            return (
              <button
                key={bar.branch}
                type="button"
                className="nodetree-vitals-bar"
                data-head={bar.head || undefined}
                data-remote={remote !== 'synced' ? remote : undefined}
                style={
                  { '--h': `${6 + Math.round(16 * (bar.count / maxCount))}px` } as CSSProperties
                }
                title={`${bar.branch} · ${bar.count} 个节点${remoteNote}`}
                aria-label={`${bar.branch}，${bar.count} 个节点${bar.head ? '，当前检出' : ''}${remoteNote}`}
                onClick={() => props.onSelectBranch(bar.branch)}
              />
            )
          })}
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
          data-needs-login={needsLogin ? 'true' : undefined}
          aria-expanded={open}
          aria-label={
            needsLogin ? `${sync.label}。点击配置百度网盘并扫码登录` : `${sync.label}。展开明细`
          }
          title={needsLogin ? `${sync.label} · 点击登录百度网盘` : sync.label}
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
          head={head}
          summary={summary}
          sync={sync}
          status={entry?.status ?? null}
          batchTotal={entry?.batchTotal ?? 0}
          now={now}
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
  head,
  summary,
  sync,
  status,
  batchTotal,
  now,
  demo,
}: {
  projectId: string
  location: string
  head: TuiTimelineNode | undefined
  summary: ReturnType<typeof summarizeNodes>
  sync: SyncVitals
  status: TuiNetdiskStatus | null
  batchTotal: number
  now: number
  demo: boolean
}) {
  const refresh = () => void refreshVitals(projectId, location)
  const needsLogin =
    !demo && (sync.phase === 'signed-out' || (status !== null && !status.token?.valid))
  const [accountOpen, setAccountOpen] = useState(needsLogin)

  // Auto-open the inline login drawer once when the first status read reports signed-out.
  useEffect(() => {
    if (needsLogin) setAccountOpen(true)
  }, [needsLogin])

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
      <NodeTreeSync
        projectId={projectId}
        location={location}
        sync={sync}
        status={status}
        batchTotal={batchTotal}
        now={now}
        demo={demo}
        onChanged={refresh}
      />
      <div className="nodetree-netdisk-box" data-open={accountOpen ? 'true' : undefined}>
        <button
          type="button"
          className="nodetree-netdisk-toggle"
          aria-expanded={accountOpen}
          onClick={() => setAccountOpen((value) => !value)}
        >
          <span className="nodetree-netdisk-title">
            <i
              className="nodetree-sync-dot"
              data-on={status?.token?.valid || undefined}
              data-warn={needsLogin || undefined}
              aria-hidden
            />
            百度网盘账号与登录
          </span>
          <span className="nodetree-netdisk-cta">
            {accountOpen ? '收起' : needsLogin ? '立即配置与扫码登录' : '管理'}
          </span>
        </button>
        {needsLogin && !accountOpen ? (
          <p className="nodetree-netdisk-prompt">
            <span>尚未登录百度网盘，配置 AppKey / SecretKey 并扫码后即可自动同步快照。</span>
            <button
              type="button"
              className="nodetree-netdisk-prompt-btn"
              onClick={() => setAccountOpen(true)}
            >
              配置并登录
            </button>
          </p>
        ) : null}
        {accountOpen ? (
          <div className="nodetree-netdisk-body">
            <UiSlot id="settings.netdisk">
              <NetdiskPanel />
            </UiSlot>
          </div>
        ) : null}
      </div>
    </section>
  )
}
