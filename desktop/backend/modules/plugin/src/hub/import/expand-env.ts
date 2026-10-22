// Claude / Codex MCP 配置：环境变量展开（${VAR} / ${VAR:-default}）。
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('expand-env', 'plugin', 'basic')

export function expandEnvTemplates(value: string, env: NodeJS.ProcessEnv = process.env): string {
  const out = value.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g,
    (_m, name: string, fallback?: string) => {
      const v = env[name]
      if (v !== undefined && v !== '') return v
      if (fallback !== undefined) return fallback
      return `\${${name}}`
    },
  )
  if (out !== value) {
    log.debug({ event: 'env.expanded' }, 'env templates expanded')
  }
  return out
}

export function expandEnvRecord(
  record: Record<string, string> | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> | undefined {
  if (!record) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(record)) {
    out[k] = expandEnvTemplates(String(v), env)
  }
  return out
}
