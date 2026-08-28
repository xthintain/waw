// 前端产物目录：默认仓库 web/dist；不存在则不挂静态（仅 API）。
import { existsSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { createLogger } from './logger'

const log = createLogger('resolve-web-dist')

export function resolveWebDist(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): string | null {
  const raw = (env.WEB_DIST ?? '').trim()
  const candidate = raw
    ? isAbsolute(raw)
      ? raw
      : resolve(cwd, raw)
    : resolve(cwd, '../../web/dist')
  const index = join(candidate, 'index.html')
  const found = existsSync(index)
  log.debug({ layer: 'sys', dist: candidate, found, event: 'webDist.resolve' }, 'resolve web dist')
  return found ? candidate : null
}
