// Claude / Codex MCP 配置：环境变量展开（${VAR} / ${VAR:-default}）。
// 复制自 agent-service@8cce5c34 business/plugin-hub/import/expand-env.ts（fork）。
// 剪除面：
//   1) 日志：shared/logger → TUI layerLogger（经 ../../../logging/index.js，TUI 不直接依赖 pino）。
//   2) 缺失变量语义：web 版保留 `${NAME}` 字面量，TUI 计划测试要求缺省展开为空串
//      （expandEnvTemplates('a${NOPE}b', {}) === 'ab'），故缺失无 fallback 时返回 ''。
// 保留：${VAR} 替换、${VAR:-default} fallback、expandEnvRecord 原样。
import { layerLogger } from '../../../logging/index.js'

const log = layerLogger('expand-env', 'plugin', 'basic')

export function expandEnvTemplates(value: string, env: NodeJS.ProcessEnv = process.env): string {
  const out = value.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g,
    (_m, name: string, fallback?: string) => {
      const v = env[name]
      if (v !== undefined && v !== '') return v
      if (fallback !== undefined) return fallback
      return ''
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
