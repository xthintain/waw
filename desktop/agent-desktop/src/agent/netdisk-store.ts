/**
 * The Baidu Netdisk login in settings: account state, the device-code flow and
 * its poll clock.
 *
 * The clock lives HERE, not in the panel. A QR code stays valid after the
 * settings dialog closes, so a timer tied to that component would silently
 * abandon a login the user already started (and may be scanning right now).
 * The panel only renders what this store says.
 */
import type { NetdiskProblemScope } from '../lib/netdisk-problem'
import { loadTree } from './tree-store'
import {
  tuiFetchNetdiskStatus,
  tuiNetdiskAuthBegin,
  tuiNetdiskAuthPoll,
  tuiNetdiskBind,
  tuiNetdiskProjects,
  tuiNetdiskPull,
  tuiNetdiskSaveCredentials,
  tuiNetdiskSync,
  tuiNetdiskVerify,
} from './tui-host-api'
import type {
  TuiNetdiskPoll,
  TuiNetdiskStatus,
  TuiPullReport,
  TuiRemoteProject,
  TuiVerifyReport,
} from './tui-types'

export type NetdiskDevice = {
  deviceCode: string
  userCode: string
  verificationUrl: string
  /** Baidu-hosted QR image; empty when Baidu did not return one. */
  qrcodeUrl: string
  /** Epoch ms the code stops being accepted. */
  expiresAt: number
  /** Current poll spacing; `slow_down` widens it. */
  intervalMs: number
}

export type NetdiskPollState = 'idle' | 'waiting' | 'done' | 'expired' | 'denied'

/** Which project-sync operation is running, so the panel can disable its buttons. */
export type NetdiskBusy = 'sync' | 'pull' | 'bind' | 'verify' | null

/** The project a sync action runs against; `treeProjectId` refreshes its timeline. */
export type NetdiskTarget = {
  location: string
  treeProjectId?: string
}

export type NetdiskState = {
  status: TuiNetdiskStatus | null
  loading: boolean
  saving: boolean
  error: string | null
  device: NetdiskDevice | null
  pollState: NetdiskPollState
  /** The one line under the QR card (waiting / success / expiry). */
  message: string
  /** Remote projects under the app sandbox, for the inline picker. */
  remoteProjects: TuiRemoteProject[]
  projectsLoading: boolean
  busy: NetdiskBusy
  pullReport: TuiPullReport | null
  verifyReport: TuiVerifyReport | null
  /** Binding failures stay next to the picker instead of replacing the row. */
  bindError: string | null
  /** Which operation produced `error`, so the panel can title and place it. */
  errorScope: NetdiskProblemScope | null
  /** Highest pending count seen since the queue drained; the progress denominator. */
  batchTotal: number
}

const EMPTY: NetdiskState = {
  status: null,
  loading: false,
  saving: false,
  error: null,
  device: null,
  pollState: 'idle',
  message: '',
  remoteProjects: [],
  projectsLoading: false,
  busy: null,
  pullReport: null,
  verifyReport: null,
  bindError: null,
  errorScope: null,
  batchTotal: 0,
}

let state = EMPTY
let version = 0
const listeners = new Set<() => void>()

/** The location the next poll / status refresh is about; '' means no project. */
let location = ''
let timer: ReturnType<typeof setTimeout> | null = null
/** Bumped by begin/cancel, so a late reply from an old login cannot land. */
let generation = 0
let refreshGeneration = 0

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

function patch(next: Partial<NetdiskState>): void {
  state = { ...state, ...next }
  emit()
}

export function getNetdiskState(): NetdiskState {
  return state
}

/**
 * The project the stored status and reports belong to. Surfaces that show
 * per-project data must compare it with their own location before trusting it.
 */
export function getNetdiskLocation(): string {
  return location
}

export function getNetdiskVersion(): number {
  return version
}

export function subscribeNetdisk(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function cancelTimer(): void {
  if (timer !== null) clearTimeout(timer)
  timer = null
}

function schedule(gen: number, delayMs: number): void {
  cancelTimer()
  timer = setTimeout(() => {
    timer = null
    void pollOnce(gen)
  }, delayMs)
}

/** Read the account state (and, with a local project, its sync status). */
export async function refreshNetdisk(
  nextLocation?: string,
  options?: { silent?: boolean },
): Promise<void> {
  if (nextLocation !== undefined && nextLocation !== location) {
    // Reports belong to one project: keeping them across a project switch
    // would show another project's branches under this project's name.
    location = nextLocation
    patch({
      pullReport: null,
      verifyReport: null,
      bindError: null,
      remoteProjects: [],
      error: null,
      errorScope: null,
      batchTotal: 0,
    })
  }
  const gen = ++refreshGeneration
  if (!options?.silent) patch({ loading: true })
  const status = await tuiFetchNetdiskStatus(location)
  if (gen !== refreshGeneration) return
  const pending = status.sync?.pending ?? 0
  // `batchTotal` keeps the denominator after the queue starts draining; it
  // resets only when the queue is empty, so a new batch starts from zero.
  const batchTotal = pending === 0 ? 0 : Math.max(state.batchTotal, pending)
  if (!status.ok) {
    patch({
      loading: false,
      status,
      batchTotal,
      error: status.message ?? '百度网盘状态读取失败',
      errorScope: 'status',
    })
    return
  }
  // A silent refresh must not wipe the result of an explicit action. A drained
  // queue does settle a previous sync error, though.
  const settledSync = state.errorScope === 'sync' && pending === 0 && !status.sync?.syncDiagnostic
  const keepError = state.errorScope !== null && state.errorScope !== 'status' && !settledSync
  patch({
    loading: false,
    status,
    batchTotal,
    ...(keepError ? {} : { error: null, errorScope: null }),
  })
}

/** Store the app credentials. Resolves true when the file was written. */
export async function saveNetdiskCredentials(appKey: string, secretKey: string): Promise<boolean> {
  patch({ saving: true, error: null, errorScope: null })
  const reply = await tuiNetdiskSaveCredentials({ appKey, secretKey })
  if (!reply.ok) {
    patch({ saving: false, error: reply.message ?? '保存凭据失败', errorScope: 'save' })
    return false
  }
  patch({ saving: false, status: reply, error: null, errorScope: null, message: '凭据已保存' })
  await refreshNetdisk()
  return true
}

/** Ask Baidu for a device code and start the poll clock. */
export async function beginNetdiskLogin(nextLocation?: string): Promise<void> {
  if (nextLocation !== undefined) location = nextLocation
  cancelTimer()
  const gen = ++generation
  patch({
    error: null,
    errorScope: null,
    device: null,
    pollState: 'waiting',
    message: '正在向百度申请登录二维码…',
  })
  const reply = await tuiNetdiskAuthBegin()
  if (gen !== generation) return
  if (!reply.ok || !reply.deviceCode) {
    patch({
      pollState: 'idle',
      message: '',
      error: reply.message ?? '生成登录二维码失败',
      errorScope: 'login',
    })
    return
  }
  const expiresIn = reply.expiresIn && reply.expiresIn > 0 ? reply.expiresIn : 300
  const interval = reply.interval && reply.interval > 0 ? reply.interval : 5
  patch({
    device: {
      deviceCode: reply.deviceCode,
      userCode: reply.userCode ?? '',
      verificationUrl: reply.verificationUrl ?? '',
      qrcodeUrl: reply.qrcodeUrl ?? '',
      expiresAt: Date.now() + expiresIn * 1_000,
      intervalMs: Math.max(5, interval) * 1_000,
    },
    message: '用百度 App 扫码，并在手机上确认登录',
  })
  schedule(gen, Math.max(5, interval) * 1_000)
}

/** Stop polling and forget the code (the user closed the QR card). */
export function cancelNetdiskLogin(): void {
  generation += 1
  cancelTimer()
  patch({ device: null, pollState: 'idle', message: '' })
}

async function pollOnce(gen: number): Promise<void> {
  // Only the generation guard decides staleness. A global "already polling"
  // flag made the first poll of a NEW login (started while the previous one
  // was in flight) return without scheduling, so polling stopped for good.
  if (gen !== generation) return
  const device = state.device
  if (!device) return
  if (Date.now() >= device.expiresAt) {
    finishDevice('expired', '二维码已过期，请刷新')
    return
  }
  const reply = await tuiNetdiskAuthPoll({
    deviceCode: device.deviceCode,
    ...(location ? { location } : {}),
  })
  if (gen !== generation) return

  if (!reply.ok) {
    finishDevice('idle', '')
    patch({ error: reply.message ?? '登录状态查询失败，请重新生成二维码', errorScope: 'login' })
    return
  }
  switch (reply.state) {
    case 'pending':
      patch({ message: '等待手机端确认…' })
      schedule(gen, device.intervalMs)
      return
    case 'slow_down': {
      // Baidu asks for a wider gap; it also means the code is still alive.
      const intervalMs = device.intervalMs + 5_000
      patch({
        device: { ...device, intervalMs },
        message: '百度要求降低查询频率，继续等待…',
      })
      schedule(gen, intervalMs)
      return
    }
    case 'expired':
      finishDevice('expired', '二维码已过期，请刷新')
      return
    case 'denied':
      finishDevice('denied', '你在手机端取消了授权')
      return
    case 'done':
      completeLogin(reply)
      return
    default:
      finishDevice('idle', '')
      patch({ error: '登录返回了无法识别的状态，请重新生成二维码', errorScope: 'login' })
  }
}

function finishDevice(pollState: NetdiskPollState, message: string): void {
  generation += 1
  cancelTimer()
  patch({ device: null, pollState, message })
}

function completeLogin(reply: TuiNetdiskPoll): void {
  const flush = reply.flush
  const synced = flush ? `，已同步 ${flush.synced} 个快照` : ''
  const pending = flush && flush.pending > 0 ? `，还有 ${flush.pending} 个待上传` : ''
  const message = reply.flushError ? '登录成功；暂存快照同步失败' : `登录成功${synced}${pending}`
  finishDevice('done', message)
  patch(
    reply.flushError
      ? { error: reply.flushError, errorScope: 'sync' }
      : { error: null, errorScope: null },
  )
  void refreshNetdisk()
}

// ---- 项目同步：远端列表、绑定、下拉、上传、校验 ----

/** Lists remote projects for the inline picker (no local project required). */
export async function loadProjects(nextLocation?: string): Promise<void> {
  if (nextLocation !== undefined) location = nextLocation
  patch({ projectsLoading: true, bindError: null })
  const reply = await tuiNetdiskProjects(location)
  patch({
    projectsLoading: false,
    remoteProjects: reply.repos,
    ...(reply.ok ? {} : { bindError: reply.message ?? '读取远端项目失败' }),
  })
}

/**
 * Aligns this project with one remote identity. A legacy remote (no
 * `project.json`) is bound by its directory and gets an identity created.
 */
export async function bindProject(input: {
  location: string
  treeProjectId?: string
  projectId?: string
  remoteRoot?: string
  name?: string
}): Promise<boolean> {
  patch({ busy: 'bind', bindError: null })
  const reply = await tuiNetdiskBind({
    location: input.location,
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(input.remoteRoot ? { remoteRoot: input.remoteRoot } : {}),
    ...(input.name ? { name: input.name } : {}),
  })
  if (!reply.ok) {
    patch({ busy: null, bindError: reply.message ?? '绑定远端项目失败' })
    return false
  }
  patch({
    busy: null,
    bindError: null,
    pullReport: null,
    verifyReport: null,
    message: `已绑定「${reply.name || '远端项目'}」`,
  })
  await refreshNetdisk(input.location)
  await loadProjects(input.location)
  await reloadTimeline(input.treeProjectId, input.location)
  return true
}

/** Pulls what the remote has and this machine does not; never moves a branch. */
export async function pullFromRemote(target: NetdiskTarget): Promise<void> {
  patch({ busy: 'pull', error: null, errorScope: null, pullReport: null })
  const report = await tuiNetdiskPull({ location: target.location })
  if (!report.ok) {
    patch({ busy: null, error: report.message ?? '从网盘拉取失败', errorScope: 'pull' })
    return
  }
  // Remember the project before refreshing: a refresh for the SAME project must
  // not be mistaken for a project switch and wipe the report just set.
  location = target.location
  patch({
    busy: null,
    error: null,
    errorScope: null,
    pullReport: report,
    message: pullSummary(report),
  })
  await refreshNetdisk(target.location)
  await reloadTimeline(target.treeProjectId, target.location)
}

/** Flushes the queued snapshots now instead of waiting for the retry clock. */
export async function syncNow(target: NetdiskTarget): Promise<void> {
  patch({ busy: 'sync', error: null, errorScope: null })
  const flush = await tuiNetdiskSync(target.location)
  if (!flush.ok) {
    patch({ busy: null, error: flush.message ?? '同步到网盘失败', errorScope: 'sync' })
    return
  }
  const pending = flush.pending > 0 ? `，还有 ${flush.pending} 个待重试` : ''
  location = target.location
  patch({
    busy: null,
    error: null,
    errorScope: null,
    message:
      flush.synced > 0 ? `已上传 ${flush.synced} 个快照${pending}` : `没有待上传的快照${pending}`,
  })
  await refreshNetdisk(target.location)
  await reloadTimeline(target.treeProjectId, target.location)
}

/** Read-only comparison: which branches are synced, ahead, behind or diverged. */
export async function verifyRemote(target: NetdiskTarget): Promise<void> {
  patch({ busy: 'verify', error: null, errorScope: null, verifyReport: null })
  const report = await tuiNetdiskVerify(target.location)
  if (!report.ok) {
    patch({ busy: null, error: report.message ?? '校验网盘状态失败', errorScope: 'verify' })
    return
  }
  patch({ busy: null, error: null, errorScope: null, verifyReport: report })
}

function pullSummary(report: TuiPullReport): string {
  if (report.nodesImported === 0) return '已是最新，网盘没有新的快照'
  const diverged = report.branches.filter((branch) => branch.action === 'diverged').length
  const kept = diverged > 0 ? `，${diverged} 个分叉分支已另存为 pull/…` : ''
  return `已拉取 ${report.nodesImported} 个快照${kept}`
}

async function reloadTimeline(
  treeProjectId: string | undefined,
  nextLocation: string,
): Promise<void> {
  if (!treeProjectId) return
  await loadTree(treeProjectId, nextLocation)
}
