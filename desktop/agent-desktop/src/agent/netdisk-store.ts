/**
 * The Baidu Netdisk login in settings: account state, the device-code flow and
 * its poll clock.
 *
 * The clock lives HERE, not in the panel. A QR code stays valid after the
 * settings dialog closes, so a timer tied to that component would silently
 * abandon a login the user already started (and may be scanning right now).
 * The panel only renders what this store says.
 */
import {
  tuiFetchNetdiskStatus,
  tuiNetdiskAuthBegin,
  tuiNetdiskAuthPoll,
  tuiNetdiskSaveCredentials,
} from './tui-bridge'
import type { TuiNetdiskPoll, TuiNetdiskStatus } from './tui-types'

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

export type NetdiskState = {
  status: TuiNetdiskStatus | null
  loading: boolean
  saving: boolean
  error: string | null
  device: NetdiskDevice | null
  pollState: NetdiskPollState
  /** The one line under the QR card (waiting / success / expiry). */
  message: string
}

const EMPTY: NetdiskState = {
  status: null,
  loading: false,
  saving: false,
  error: null,
  device: null,
  pollState: 'idle',
  message: '',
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
export async function refreshNetdisk(nextLocation?: string): Promise<void> {
  if (nextLocation !== undefined) location = nextLocation
  const gen = ++refreshGeneration
  patch({ loading: true })
  const status = await tuiFetchNetdiskStatus(location)
  if (gen !== refreshGeneration) return
  patch({
    loading: false,
    status,
    error: status.ok ? null : (status.message ?? '百度网盘状态读取失败'),
  })
}

/** Store the app credentials. Resolves true when the file was written. */
export async function saveNetdiskCredentials(appKey: string, secretKey: string): Promise<boolean> {
  patch({ saving: true, error: null })
  const reply = await tuiNetdiskSaveCredentials({ appKey, secretKey })
  if (!reply.ok) {
    patch({ saving: false, error: reply.message ?? '保存凭据失败' })
    return false
  }
  patch({ saving: false, status: reply, error: null, message: '凭据已保存' })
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
    device: null,
    pollState: 'waiting',
    message: '正在向百度申请登录二维码…',
  })
  const reply = await tuiNetdiskAuthBegin()
  if (gen !== generation) return
  if (!reply.ok || !reply.deviceCode) {
    patch({ pollState: 'idle', message: '', error: reply.message ?? '生成登录二维码失败' })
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
    patch({ error: reply.message ?? '登录状态查询失败，请重新生成二维码' })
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
      patch({ error: '登录返回了无法识别的状态，请重新生成二维码' })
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
  const message = reply.flushError
    ? `登录成功；暂存快照同步失败：${reply.flushError}`
    : `登录成功${synced}${pending}`
  finishDevice('done', message)
  void refreshNetdisk()
}
