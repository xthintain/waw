// 网盘配置落在项目 `.waw/bdy/`，由 agent-service 注入 bdy-core。
// 不依赖 CLI；若项目配置尚无 AppKey，则一次性从旧 CLI 文件迁入 AK/SK（及未过期 token）。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('bdy-config', 'remote', 'basic')

interface BdyFile {
  app_key?: string
  secret_key?: string
  access_token?: string
  refresh_token?: string
  expires_at?: string
}

function repoRootFromCwd(): string {
  const cwd = process.cwd()
  const candidates = [join(cwd, '..', '..'), cwd, join(cwd, '..', '..', '..')]
  for (const root of candidates) {
    if (existsSync(join(root, 'native', 'bdy-core', 'dist', 'bdy-core'))) {
      return root
    }
    if (
      existsSync(join(root, 'pnpm-workspace.yaml')) &&
      existsSync(join(root, 'native', 'bdy-core'))
    ) {
      return root
    }
  }
  return join(cwd, '..', '..')
}

function readJson(path: string): BdyFile {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown
    if (!raw || typeof raw !== 'object') return {}
    return raw as BdyFile
  } catch {
    return {}
  }
}

function hasApp(c: BdyFile): boolean {
  return Boolean(c.app_key?.trim() && c.secret_key?.trim())
}

/** 项目内网盘配置目录，并确保 AK/SK 已写入（不提交 git，目录在 .waw/）。 */
export function ensureBdyConfigHome(): string {
  const fromEnv = process.env.BDY_CONFIG_HOME?.trim()
  const home = fromEnv || join(repoRootFromCwd(), '.waw', 'bdy')
  mkdirSync(home, { recursive: true })
  const dest = join(home, 'config.json')
  if (existsSync(dest) && hasApp(readJson(dest))) {
    return home
  }
  const current = existsSync(dest) ? readJson(dest) : {}
  const legacyPath = join(homedir(), '.config', 'bdy', 'config.json')
  const legacy = existsSync(legacyPath) ? readJson(legacyPath) : {}
  const next: BdyFile = {
    ...legacy,
    ...current,
    app_key: process.env.BDY_APP_KEY?.trim() || current.app_key || legacy.app_key,
    secret_key: process.env.BDY_SECRET_KEY?.trim() || current.secret_key || legacy.secret_key,
  }
  if (hasApp(next)) {
    writeFileSync(dest, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
    log.info(
      { embedded: true, event: 'bdy.config.embedded' },
      'netdisk config embedded under project .waw/bdy',
    )
  }
  return home
}
