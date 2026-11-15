#!/usr/bin/env node
// Architecture gate: fail on new imports that cross a module boundary.
//
// The rules below are the executable form of the dependency directions in
// docs/architecture.md. Existing debt is recorded in boundaries-baseline.json;
// the baseline may only shrink. Run with --write-baseline after removing a
// violation (never to accept a new one), and --report / --cycles to survey.
//
// No third-party parser or dependency: regex extraction is enough for static
// `import` / `export … from` / `import()` / `require()` specifiers. A specifier
// that cannot be resolved to a repo file still counts for package-level rules
// (e.g. `@waw/agent-service`), just not for path-level ones.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BASELINE_PATH = join(ROOT, 'scripts', 'boundaries-baseline.json')

const SCAN_ROOTS = [
  'services/agent-service/src',
  'services/auth-service/src',
  'services/gateway/src',
  'services/workspace-service/src',
  'packages',
  'web/src',
  'tui/src',
  'desktop/agent-desktop/src',
]

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  'data',
  'generated',
  '.waw',
  '.bdynd',
  '.git',
  'logs',
  'tmp',
])

const SOURCE_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/

/** Directories that own a package name. */
const PACKAGE_MANIFESTS = [
  'services/agent-service',
  'services/auth-service',
  'services/gateway',
  'services/workspace-service',
  'packages/dev-runtime',
  'packages/llm-compat',
  'packages/logger',
  'packages/plan-core',
  'packages/plugin-sdk',
  'packages/shared-types',
  'web',
  'tui',
  'desktop/agent-desktop',
]

/**
 * Zone rules. `from` matches the importing file's repo path (prefix, with a
 * trailing slash). `forbid` may match a resolved target path and/or the raw
 * specifier. `allow` exempts target prefixes (used for public barrels).
 * Severity `warn` reports but does not fail the build.
 */
const RULES = [
  {
    id: 'shared-types-leaf',
    from: ['packages/shared-types/'],
    forbid: [
      { spec: /^@waw\//, message: '契约包不能依赖任何 @waw/* 包' },
      { path: 'services/' },
      { path: 'web/' },
      { path: 'tui/' },
      { path: 'desktop/' },
    ],
  },
  {
    id: 'packages-leaf',
    from: ['packages/'],
    forbid: [{ path: 'services/' }, { path: 'web/' }, { path: 'tui/' }, { path: 'desktop/' }],
  },
  {
    id: 'services-no-apps',
    from: ['services/'],
    forbid: [{ path: 'web/' }, { path: 'tui/' }, { path: 'desktop/' }],
  },
  {
    id: 'web-no-backend',
    from: ['web/'],
    forbid: [
      { path: 'services/' },
      { path: 'tui/' },
      { path: 'desktop/' },
      { spec: /^@waw\/(?:gateway|agent-service|auth-service|workspace-service)(?:\/|$)/ },
      { spec: /^@waw\/(?:tui|agent-desktop)(?:\/|$)/ },
    ],
  },
  {
    id: 'tui-no-apps',
    from: ['tui/'],
    forbid: [
      { path: 'services/' },
      { path: 'web/' },
      { path: 'desktop/' },
      { spec: /^@waw\/(?:gateway|agent-service|auth-service|workspace-service)(?:\/|$)/ },
      { spec: /^@waw\/(?:web|agent-desktop)(?:\/|$)/ },
    ],
  },
  {
    id: 'desktop-no-apps',
    from: ['desktop/agent-desktop/'],
    forbid: [
      { path: 'services/' },
      {
        path: 'web/',
        // 唯一例外：桌面与 web 各自维护一份工具能力字典（见 P1 决策：两份 + 可比性测试，
        // 而不是公共包）；该文件是纯字典、无 web 依赖，只有它的可比性测试读它。
        allow: ['web/src/lib/tool-catalog.ts'],
      },
      { path: 'tui/' },
      { spec: /^@waw\/(?:gateway|agent-service|auth-service|workspace-service|web|tui)(?:\/|$)/ },
    ],
  },
  {
    id: 'agent-business-no-api',
    from: ['services/agent-service/src/business/'],
    forbid: [{ path: 'services/agent-service/src/api/' }],
  },
  {
    id: 'agent-business-no-agents',
    from: ['services/agent-service/src/business/'],
    forbid: [{ path: 'services/agent-service/src/agents/' }],
  },
  {
    id: 'agent-shared-no-business',
    from: ['services/agent-service/src/shared/', 'services/agent-service/src/config/'],
    forbid: [
      { path: 'services/agent-service/src/business/' },
      { path: 'services/agent-service/src/api/' },
      { path: 'services/agent-service/src/agents/' },
    ],
  },
  {
    id: 'agent-api-no-db',
    from: ['services/agent-service/src/api/'],
    forbid: [
      { path: 'services/agent-service/src/db/' },
      { spec: /(?:^|\/)prisma\.service(?:\.|$)/ },
    ],
  },
  {
    id: 'workflow-graph-pure',
    from: ['services/agent-service/src/workflow/graph/'],
    forbid: [
      { spec: /^node:(?:fs|child_process|net|http|https|dgram|worker_threads)(?:\/|$)/ },
      { spec: /^@nestjs\// },
      { spec: /^prisma$/ },
      { path: 'services/agent-service/src/api/' },
      { path: 'services/agent-service/src/business/' },
      { path: 'services/agent-service/src/workflow/runner/' },
      { path: 'services/agent-service/src/workflow/worker/' },
    ],
  },
  {
    id: 'web-layers-no-chat',
    from: ['web/src/stores/', 'web/src/lib/', 'web/src/hooks/'],
    forbid: [
      {
        path: 'web/src/components/chat/',
        allow: ['web/src/components/chat/public'],
        message: '状态/工具层不能依赖聊天组件；共享类型放 lib/',
      },
    ],
    severity: 'error',
  },
  {
    id: 'web-ui-no-models',
    from: ['web/src/components/ui/'],
    forbid: [{ path: 'web/src/components/models/', message: '通用 UI 不能依赖模型业务组件' }],
    severity: 'error',
  },
  {
    id: 'engineering-tree-no-chat-deep',
    from: ['web/src/components/engineering-tree/'],
    forbid: [
      {
        path: 'web/src/components/chat/',
        allow: ['web/src/components/chat/public'],
        message: '工程树只允许从聊天公共入口取组件',
      },
    ],
    severity: 'error',
  },
  {
    id: 'desktop-components-no-bridge',
    from: [
      'desktop/agent-desktop/src/components/',
      'desktop/agent-desktop/src/main/',
      'desktop/agent-desktop/src/sidebar/',
    ],
    forbid: [
      {
        path: 'desktop/agent-desktop/src/agent/tui-host-transport',
        message: '组件层用 tui-host-api 的分组入口，不直接依赖 transport',
      },
      {
        path: 'desktop/agent-desktop/src/agent/tui-host-api/',
        allow: ['desktop/agent-desktop/src/agent/tui-host-api/index.ts'],
        message: '组件层用 tui-host-api 的分组入口，不直接依赖单个域模块',
      },
    ],
    severity: 'error',
  },
]

function toPosix(value) {
  return value.split(sep).join('/')
}

function walk(dir, files) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') && entry.name !== '.') continue
    if (SKIP_DIRS.has(entry.name)) continue
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) {
      walk(abs, files)
    } else if (entry.isFile() && SOURCE_EXT.test(entry.name)) {
      files.push(abs)
    }
  }
}

function collectFiles() {
  const files = []
  for (const root of SCAN_ROOTS) walk(join(ROOT, root), files)
  return files.sort()
}

function packageNameMap() {
  const map = new Map()
  for (const dir of PACKAGE_MANIFESTS) {
    const manifest = join(ROOT, dir, 'package.json')
    if (!existsSync(manifest)) continue
    try {
      const parsed = JSON.parse(readFileSync(manifest, 'utf8'))
      if (typeof parsed.name === 'string') map.set(parsed.name, dir)
    } catch {
      // A malformed manifest is not this script's problem.
    }
  }
  return map
}

const IMPORT_PATTERNS = [
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\b(?:import|export)\s+(?:type\s+)?[^'";]*?\bfrom\s*['"]([^'"]+)['"]/gs,
  /\bimport\s+['"]([^'"]+)['"]/g,
]

function extractSpecifiers(source) {
  const found = new Set()
  for (const pattern of IMPORT_PATTERNS) {
    pattern.lastIndex = 0
    let match
    while ((match = pattern.exec(source)) !== null) found.add(match[1])
  }
  return [...found]
}

function isFile(abs) {
  try {
    return statSync(abs).isFile()
  } catch {
    return false
  }
}

function resolveRelative(fromAbs, spec) {
  const base = resolve(dirname(fromAbs), spec)
  const candidates = [base]
  for (const ext of ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']) candidates.push(base + ext)
  if (/\.(?:js|jsx|mjs|cjs)$/.test(base)) {
    const stem = base.replace(/\.(?:js|jsx|mjs|cjs)$/, '')
    candidates.push(`${stem}.ts`, `${stem}.tsx`)
  }
  for (const ext of ['.ts', '.tsx', '.js', '.jsx']) candidates.push(join(base, `index${ext}`))
  for (const candidate of candidates) {
    if (isFile(candidate)) return toPosix(relative(ROOT, candidate))
  }
  return null
}

function resolveSpecifier(fromAbs, spec, packages) {
  if (spec.startsWith('.')) return resolveRelative(fromAbs, spec)
  if (spec.startsWith('node:') || spec.startsWith('/')) return null
  const scoped = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]
  const dir = packages.get(scoped)
  if (!dir) return null
  const rest = spec.slice(scoped.length).replace(/^\//, '')
  if (!rest) return dir
  const target = `${dir}/${rest}`
  return resolveRelative(join(ROOT, dir, 'index.ts'), `./${rest}`) ?? target
}

function matchesPrefix(path, prefixes) {
  return prefixes.some((prefix) => path === prefix || path.startsWith(prefix))
}

function checkFile(abs, packages) {
  const rel = toPosix(relative(ROOT, abs))
  const source = readFileSync(abs, 'utf8')
  const hits = []
  for (const spec of extractSpecifiers(source)) {
    const resolved = resolveSpecifier(abs, spec, packages)
    for (const rule of RULES) {
      if (!matchesPrefix(rel, rule.from)) continue
      for (const forbid of rule.forbid) {
        const pathHit = forbid.path && resolved && resolved.startsWith(forbid.path)
        const specHit = forbid.spec && forbid.spec.test(spec)
        if (!pathHit && !specHit) continue
        if (forbid.allow && resolved && matchesPrefix(resolved, forbid.allow)) continue
        hits.push({
          rule: rule.id,
          severity: rule.severity ?? 'error',
          file: rel,
          target: resolved ?? spec,
          spec,
          message: forbid.message ?? `禁止依赖 ${forbid.path ?? String(forbid.spec)}`,
        })
        break
      }
    }
  }
  return hits
}

function collectViolations(files, packages) {
  const all = []
  for (const file of files) all.push(...checkFile(file, packages))
  const seen = new Set()
  return all.filter((hit) => {
    const key = `${hit.rule}|${hit.file}|${hit.target}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function keyOf(hit) {
  return `${hit.rule}|${hit.file}|${hit.target}`
}

function readBaseline() {
  if (!existsSync(BASELINE_PATH)) return new Set()
  const parsed = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'))
  return new Set(Array.isArray(parsed.violations) ? parsed.violations : [])
}

function writeBaseline(violations) {
  const payload = {
    version: 1,
    note: 'Existing boundary debt. This list may only shrink; fix the import instead of adding entries.',
    violations: [...new Set(violations.map(keyOf))].sort(),
  }
  writeFileSync(BASELINE_PATH, `${JSON.stringify(payload, null, 2)}\n`)
  process.stdout.write(
    `已写入 ${payload.violations.length} 条基线 → ${relative(ROOT, BASELINE_PATH)}\n`,
  )
}

function report(violations, baseline) {
  const current = new Set(violations.map(keyOf))
  const stale = [...baseline].filter((key) => !current.has(key))
  const byRule = new Map()
  for (const hit of violations) {
    const bucket = byRule.get(hit.rule) ?? { error: 0, warn: 0 }
    bucket[hit.severity] += 1
    byRule.set(hit.rule, bucket)
  }
  process.stdout.write(`边界规则命中 ${violations.length} 条，基线 ${baseline.size} 条\n`)
  for (const [rule, counts] of [...byRule].sort()) {
    process.stdout.write(`  ${rule}: ${counts.error} error / ${counts.warn} warn\n`)
  }
  if (stale.length > 0) {
    process.stdout.write(`基线中已失效 ${stale.length} 条（可删除）：\n`)
    for (const key of stale.slice(0, 20)) process.stdout.write(`  ${key}\n`)
    if (stale.length > 20) process.stdout.write(`  … 另有 ${stale.length - 20} 条\n`)
  }
}

function listStale(baseline, violations) {
  const current = new Set(violations.map(keyOf))
  const stale = [...baseline].filter((key) => !current.has(key)).sort()
  for (const key of stale) process.stdout.write(`${key}\n`)
  process.stdout.write(`共 ${stale.length} 条失效基线\n`)
}

function graphCycles(files, packages) {
  const nodeSet = new Set(files.map((abs) => toPosix(relative(ROOT, abs))))
  const edges = new Map()
  for (const abs of files) {
    const from = toPosix(relative(ROOT, abs))
    const targets = new Set()
    for (const spec of extractSpecifiers(readFileSync(abs, 'utf8'))) {
      const resolved = resolveSpecifier(abs, spec, packages)
      if (resolved && nodeSet.has(resolved) && resolved !== from) targets.add(resolved)
    }
    edges.set(from, [...targets])
  }
  let index = 0
  const stack = []
  const onStack = new Set()
  const indices = new Map()
  const low = new Map()
  const sccs = []
  const visit = (node) => {
    indices.set(node, index)
    low.set(node, index)
    index += 1
    stack.push(node)
    onStack.add(node)
    for (const next of edges.get(node) ?? []) {
      if (!indices.has(next)) {
        visit(next)
        low.set(node, Math.min(low.get(node), low.get(next)))
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node), indices.get(next)))
      }
    }
    if (low.get(node) === indices.get(node)) {
      const group = []
      let member
      do {
        member = stack.pop()
        onStack.delete(member)
        group.push(member)
      } while (member !== node)
      if (group.length > 1) sccs.push(group.sort())
    }
  }
  for (const node of edges.keys()) if (!indices.has(node)) visit(node)
  sccs.sort((a, b) => b.length - a.length)
  process.stdout.write(`循环依赖 ${sccs.length} 组（仅报告，不阻断）\n`)
  for (const group of sccs.slice(0, 20)) {
    process.stdout.write(`  [${group.length}] ${group.join(' ↔ ')}\n`)
  }
  if (sccs.length > 20) process.stdout.write(`  … 另有 ${sccs.length - 20} 组\n`)
}

function main() {
  const args = new Set(process.argv.slice(2))
  const files = collectFiles()
  const packages = packageNameMap()
  const violations = collectViolations(files, packages)

  if (args.has('--cycles')) {
    graphCycles(files, packages)
    return
  }

  if (args.has('--write-baseline')) {
    writeBaseline(violations)
    return
  }

  const baseline = readBaseline()

  if (args.has('--report')) {
    report(violations, baseline)
    return
  }

  if (args.has('--stale')) {
    listStale(baseline, violations)
    return
  }

  const known = new Set(baseline)
  const fresh = violations.filter((hit) => !known.has(keyOf(hit)))
  const errors = fresh.filter((hit) => hit.severity === 'error')
  const warns = fresh.filter((hit) => hit.severity === 'warn')

  for (const hit of warns) {
    process.stderr.write(`warn  ${hit.rule}  ${hit.file} → ${hit.spec}\n`)
  }
  for (const hit of errors) {
    process.stderr.write(`error ${hit.rule}  ${hit.file} → ${hit.spec}\n  ${hit.message}\n`)
  }

  if (errors.length > 0) {
    process.stderr.write(
      `\n边界检查失败：${errors.length} 条新增违规。修复 import，不要把新条目写进基线。\n`,
    )
    process.exit(1)
  }

  process.stdout.write(
    `边界检查通过（扫描 ${files.length} 个文件，基线 ${baseline.size} 条，新增 0 条 error）\n`,
  )
}

main()
