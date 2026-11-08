/**
 * `/tree/netdisk/*`: the Baidu Netdisk login shown in the desktop's settings.
 *
 * Three things are deliberate here:
 *
 * - The credential half of `/status` is read from the config file, not from Go.
 *   `netdisk.status` needs a project root and creates `.bdynd/` there, which a
 *   settings panel opened on "no project" must not do.
 * - `auth.poll` answers 200 for pending/expired/denied. Those are the device
 *   flow's normal states, and making them HTTP errors is what pushed the web
 *   page into treating every failure as "still waiting".
 * - The routes write a credential file and publish a login, so they answer on
 *   loopback only, like the timeline routes.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readJson, sendJson } from '../http-io.js'
import { readCredentialState, saveCredentials, type StoppableCore } from './bdy-credentials.js'
import { classifyNetdiskPollError } from './bdy-netdisk-poll.js'
import { resolveTreeRoot } from './bdy-paths.js'
import type { BdyService } from './bdy-service.js'

/** The slice of `BdyService` these routes use, so tests need no child process. */
export type NetdiskRouteService = Pick<
  BdyService,
  | 'available'
  | 'unavailableReason'
  | 'netdiskStatus'
  | 'netdiskAuthBegin'
  | 'netdiskAuthPoll'
  | 'netdiskProjects'
  | 'netdiskBind'
  | 'netdiskPull'
  | 'netdiskVerify'
  | 'netdiskSync'
>

export interface NetdiskRouteDeps {
  service: NetdiskRouteService
  core: StoppableCore
  configDir: string
  loopback: boolean
}

function fail(res: ServerResponse, message: string, status = 400, extra = {}): void {
  sendJson(res, status, { ok: false, message, ...extra })
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function methodNotAllowed(res: ServerResponse): true {
  fail(res, 'method not allowed', 405)
  return true
}

export async function handleNetdiskRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: NetdiskRouteDeps,
): Promise<boolean> {
  const path = url.pathname.replace(/\/+$/, '')
  if (!path.startsWith('/tree/netdisk')) return false
  if (!deps.loopback) {
    fail(res, '百度网盘登录只在宿主机本机可用', 403)
    return true
  }
  if (!deps.service.available()) {
    fail(res, deps.service.unavailableReason(), 503, { available: false })
    return true
  }

  if (path === '/tree/netdisk/status') {
    if (req.method !== 'GET') return methodNotAllowed(res)
    await answerStatus(res, deps, url.searchParams.get('location') ?? '')
    return true
  }

  if (path === '/tree/netdisk/credentials') {
    if (req.method !== 'POST') return methodNotAllowed(res)
    const body = (await readJson(req)) as { appKey?: unknown; secretKey?: unknown }
    try {
      const state = await saveCredentials(deps.core, deps.configDir, {
        appKey: typeof body.appKey === 'string' ? body.appKey : '',
        secretKey: typeof body.secretKey === 'string' ? body.secretKey : '',
      })
      sendJson(res, 200, { ok: true, available: true, ...state })
    } catch (error) {
      fail(res, messageOf(error))
    }
    return true
  }

  if (path === '/tree/netdisk/auth/begin') {
    if (req.method !== 'POST') return methodNotAllowed(res)
    const state = await readCredentialState(deps.configDir)
    if (!state.hasApp) {
      fail(
        res,
        '先在设置里填写 AppKey / SecretKey（或用 BDY_APP_KEY / BDY_SECRET_KEY 环境变量提供）',
      )
      return true
    }
    try {
      const device = await deps.service.netdiskAuthBegin()
      sendJson(res, 200, {
        ok: true,
        available: true,
        deviceCode: String(device.deviceCode ?? ''),
        userCode: String(device.userCode ?? ''),
        verificationUrl: String(device.verificationUrl ?? ''),
        qrcodeUrl: String(device.qrcodeUrl ?? ''),
        expiresIn: Number(device.expiresIn) || 0,
        interval: Number(device.interval) || 0,
      })
    } catch (error) {
      fail(res, messageOf(error))
    }
    return true
  }

  if (path === '/tree/netdisk/auth/poll') {
    if (req.method !== 'POST') return methodNotAllowed(res)
    const body = (await readJson(req)) as { deviceCode?: unknown; location?: unknown }
    const deviceCode = typeof body.deviceCode === 'string' ? body.deviceCode.trim() : ''
    if (!deviceCode) {
      fail(res, '缺少 deviceCode：请先重新生成登录二维码')
      return true
    }
    const location = typeof body.location === 'string' ? body.location : ''
    const root = await rootOf(location)
    try {
      const result = await deps.service.netdiskAuthPoll(deviceCode, root)
      sendJson(res, 200, {
        ok: true,
        state: 'done',
        ...(result.flush ? { flush: result.flush } : {}),
        ...(result.flushError ? { flushError: result.flushError } : {}),
      })
    } catch (error) {
      const message = messageOf(error)
      const state = classifyNetdiskPollError(message)
      if (state === 'other') {
        fail(res, message)
        return true
      }
      sendJson(res, 200, { ok: true, state })
    }
    return true
  }

  if (path === '/tree/netdisk/projects') {
    if (req.method !== 'GET') return methodNotAllowed(res)
    const root = await rootOf(url.searchParams.get('location') ?? '')
    try {
      const repos = await deps.service.netdiskProjects(root || undefined)
      sendJson(res, 200, { ok: true, available: true, repos })
    } catch (error) {
      fail(res, messageOf(error))
    }
    return true
  }

  if (path === '/tree/netdisk/bind') {
    if (req.method !== 'POST') return methodNotAllowed(res)
    const body = (await readJson(req)) as {
      location?: unknown
      projectId?: unknown
      remoteRoot?: unknown
      name?: unknown
    }
    const root = await rootForLocation(res, typeof body.location === 'string' ? body.location : '')
    if (!root) return true
    try {
      const result = await deps.service.netdiskBind({
        root,
        ...(typeof body.projectId === 'string' && body.projectId
          ? { projectId: body.projectId }
          : {}),
        ...(typeof body.remoteRoot === 'string' && body.remoteRoot
          ? { remoteRoot: body.remoteRoot }
          : {}),
        ...(typeof body.name === 'string' && body.name ? { name: body.name } : {}),
      })
      sendJson(res, 200, { ok: true, available: true, ...result })
    } catch (error) {
      fail(res, messageOf(error))
    }
    return true
  }

  if (path === '/tree/netdisk/pull') {
    if (req.method !== 'POST') return methodNotAllowed(res)
    const body = (await readJson(req)) as { location?: unknown; dryRun?: unknown }
    const root = await rootForLocation(res, typeof body.location === 'string' ? body.location : '')
    if (!root) return true
    try {
      const report = await deps.service.netdiskPull(root, body.dryRun === true)
      sendJson(res, 200, { ok: true, available: true, ...report })
    } catch (error) {
      fail(res, messageOf(error))
    }
    return true
  }

  if (path === '/tree/netdisk/verify') {
    if (req.method !== 'POST') return methodNotAllowed(res)
    const body = (await readJson(req)) as { location?: unknown }
    const root = await rootForLocation(res, typeof body.location === 'string' ? body.location : '')
    if (!root) return true
    try {
      const report = await deps.service.netdiskVerify(root)
      sendJson(res, 200, { ok: true, available: true, ...report })
    } catch (error) {
      fail(res, messageOf(error))
    }
    return true
  }

  if (path === '/tree/netdisk/sync') {
    if (req.method !== 'POST') return methodNotAllowed(res)
    const body = (await readJson(req)) as { location?: unknown }
    const root = await rootForLocation(res, typeof body.location === 'string' ? body.location : '')
    if (!root) return true
    try {
      const flush = await deps.service.netdiskSync(root)
      sendJson(res, 200, { ok: true, available: true, ...flush })
    } catch (error) {
      fail(res, messageOf(error))
    }
    return true
  }

  return false
}

/** Resolves a body-supplied location; answers 400 itself when it cannot. */
async function rootForLocation(res: ServerResponse, location: string): Promise<string | null> {
  if (!location.trim()) {
    fail(res, '缺少项目位置：请先在侧栏打开一个本地项目')
    return null
  }
  const resolved = await resolveTreeRoot(location)
  if ('error' in resolved) {
    fail(res, resolved.error)
    return null
  }
  return resolved.root
}

async function answerStatus(
  res: ServerResponse,
  deps: NetdiskRouteDeps,
  location: string,
): Promise<void> {
  const state = await readCredentialState(deps.configDir)
  if (!location.trim()) {
    sendJson(res, 200, { ok: true, available: true, ...state, needsProject: true })
    return
  }
  const resolved = await resolveTreeRoot(location)
  if ('error' in resolved) {
    sendJson(res, 200, {
      ok: true,
      available: true,
      ...state,
      needsProject: true,
      note: resolved.error,
    })
    return
  }
  try {
    const sync = await deps.service.netdiskStatus(resolved.root)
    sendJson(res, 200, { ok: true, available: true, ...state, needsProject: false, sync })
  } catch (error) {
    // The login is account-wide; a project that cannot answer must not hide it.
    sendJson(res, 200, {
      ok: true,
      available: true,
      ...state,
      needsProject: false,
      note: messageOf(error),
    })
  }
}

/** '' for "no project" or a location the timeline would refuse — never a guess. */
async function rootOf(location: string): Promise<string> {
  if (!location.trim()) return ''
  const resolved = await resolveTreeRoot(location)
  return 'error' in resolved ? '' : resolved.root
}
