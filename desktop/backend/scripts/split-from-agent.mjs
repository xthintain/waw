// 把 agent-service / llm-compat 按能力域拷进 desktop/backend/modules。
// 模块内部仍用相对路径；跨模块改为 @desktop/<id>/...，方便以后按包做插件。
import fs from 'node:fs'
import path from 'node:path'

const repo = path.resolve(import.meta.dirname, '../../..')
const out = path.resolve(import.meta.dirname, '..')
const modulesRoot = path.join(out, 'modules')

const agent = 'services/agent-service/src'
const biz = `${agent}/business`

/** @type {{ id: string, kind: string, from: string, into?: string }[]} */
const sources = [
  { id: 'llm-compat', kind: 'foundation', from: 'packages/llm-compat/src' },
  { id: 'shared-types', kind: 'foundation', from: 'packages/shared-types/src' },
  { id: 'logger', kind: 'foundation', from: 'packages/logger/src' },
  { id: 'shared', kind: 'foundation', from: `${agent}/shared` },
  { id: 'tool', kind: 'capability', from: `${biz}/tools` },
  { id: 'plugin', kind: 'capability', from: `${biz}/plugin-hub`, into: 'hub' },
  { id: 'plugin', kind: 'capability', from: `${biz}/mcp`, into: 'mcp' },
  { id: 'llm-hub', kind: 'capability', from: `${biz}/llm-hub` },
  { id: 'llm-hub', kind: 'capability', from: `${biz}/llm-provider.ts` },
  { id: 'llm-hub', kind: 'capability', from: `${biz}/stub-llm.ts` },
  { id: 'session', kind: 'capability', from: `${biz}/session` },
  { id: 'session', kind: 'capability', from: `${biz}/conversation-memory.ts` },
  { id: 'session', kind: 'capability', from: `${biz}/session-store.ts` },
  { id: 'session', kind: 'capability', from: `${biz}/knowledge-graph.store.ts` },
  { id: 'session', kind: 'capability', from: `${biz}/ui-message-blocks.ts` },
  { id: 'session', kind: 'capability', from: `${biz}/strip-historical-images.ts` },
  { id: 'workflow', kind: 'capability', from: `${agent}/workflow` },
  { id: 'workflow', kind: 'capability', from: `${biz}/workflow-run-bus.ts` },
  { id: 'remote', kind: 'capability', from: `${biz}/remote` },
  { id: 'agent', kind: 'capability', from: `${agent}/agents` },
  { id: 'agent', kind: 'capability', from: `${biz}/subagent-wake-bus.ts` },
  { id: 'agent', kind: 'capability', from: `${biz}/normalize-assistant-markdown.ts` },
  { id: 'agent', kind: 'capability', from: `${biz}/tool-output-sanitize.ts` },
  { id: 'settings', kind: 'capability', from: `${biz}/settings` },
  { id: 'workspace', kind: 'capability', from: `${biz}/workspaces` },
  { id: 'hooks', kind: 'capability', from: `${biz}/hooks` },
  { id: 'bdy', kind: 'capability', from: `${biz}/bdy` },
  { id: 'plans', kind: 'capability', from: `${biz}/plans` },
  { id: 'plans', kind: 'capability', from: `${biz}/plan-event-bus.ts` },
  { id: 'goals', kind: 'capability', from: `${biz}/goals` },
  { id: 'scheduler', kind: 'capability', from: `${biz}/scheduler` },
  { id: 'ocr', kind: 'capability', from: `${biz}/ocr` },
  { id: 'context', kind: 'capability', from: `${biz}/context` },
  { id: 'git', kind: 'capability', from: `${biz}/git` },
  { id: 'pursuit', kind: 'capability', from: `${biz}/pursuit` },
  { id: 'host', kind: 'host', from: `${agent}/api`, into: 'api' },
  { id: 'host', kind: 'host', from: `${agent}/config`, into: 'config' },
  { id: 'host', kind: 'host', from: `${agent}/db`, into: 'db' },
  { id: 'host', kind: 'host', from: `${agent}/cli`, into: 'cli' },
  { id: 'host', kind: 'host', from: `${agent}/main.ts` },
  { id: 'host', kind: 'host', from: `${agent}/app.module.ts` },
  { id: 'host', kind: 'host', from: `${biz}/tools-bootstrap.ts` },
]

const kinds = new Map(sources.map((s) => [s.id, s.kind]))

/**
 * Files that do NOT belong to the module their directory maps to.
 *
 * Applied AFTER the directory walk, so the more specific file wins:
 *   - the tool contract (registry, guidance, action description, builtin ids)
 *     sinks into the foundation module, so a capability package can own tools
 *     without depending on `@desktop/tool` (which depends on every capability);
 *   - the session capability owns its own tools and the per-session tool
 *     disables, instead of leaving them in the generic `tool` pile.
 *
 * Keep this list in step with the imports: nothing else should need editing.
 * Rewritten import lines can exceed the print width, so a few files come out
 * unformatted; pre-commit (lint-staged) reflows them.
 */
const reassign = [
  { from: `${biz}/tools/tool-registry.ts`, id: 'shared', into: 'tools' },
  { from: `${biz}/tools/tool-guidance.ts`, id: 'shared', into: 'tools' },
  { from: `${biz}/tools/tool-action-description.ts`, id: 'shared', into: 'tools' },
  { from: `${biz}/tools/builtin-ids.ts`, id: 'shared', into: 'tools' },
  { from: `${biz}/tools/set-session-title.tool.ts`, id: 'session', into: 'tools' },
  { from: `${biz}/tools/search-conversation-context.tool.ts`, id: 'session', into: 'tools' },
  { from: `${biz}/tools/session-tool-disables.ts`, id: 'session', into: 'tools' },
]

/** @type {{ id: string, srcRoot: string, destRoot: string, isFile: boolean }[]} */
const roots = sources.map((s) => {
  const srcRoot = path.join(repo, s.from)
  const into = s.into ? path.join(s.into) : ''
  const destRoot = s.from.endsWith('.ts')
    ? path.join(modulesRoot, s.id, 'src', into, path.basename(s.from))
    : path.join(modulesRoot, s.id, 'src', into)
  return { id: s.id, srcRoot, destRoot, isFile: s.from.endsWith('.ts') }
})
roots.sort((a, b) => b.srcRoot.length - a.srcRoot.length)

function walk(dir, acc = []) {
  for (const name of fs.readdirSync(dir)) {
    const abs = path.join(dir, name)
    const st = fs.statSync(abs)
    if (st.isDirectory()) walk(abs, acc)
    else if (name.endsWith('.ts') || name.endsWith('.d.ts') || name.endsWith('.json')) acc.push(abs)
  }
  return acc
}

/** @type {Map<string, { id: string, dest: string }>} */
const fileMap = new Map()
const copied = []

fs.rmSync(modulesRoot, { recursive: true, force: true })

for (const root of roots) {
  if (root.isFile) {
    fs.mkdirSync(path.dirname(root.destRoot), { recursive: true })
    fileMap.set(root.srcRoot, { id: root.id, dest: root.destRoot })
    copied.push(root.srcRoot)
    continue
  }
  if (!fs.existsSync(root.srcRoot)) {
    console.error('missing', root.srcRoot)
    continue
  }
  for (const abs of walk(root.srcRoot)) {
    const rel = path.relative(root.srcRoot, abs)
    const dest = path.join(root.destRoot, rel)
    fileMap.set(abs, { id: root.id, dest })
    copied.push(abs)
  }
}

for (const r of reassign) {
  const srcAbs = path.join(repo, r.from)
  if (!fileMap.has(srcAbs)) {
    console.error('reassign target missing', r.from)
    continue
  }
  const dest = path.join(modulesRoot, r.id, 'src', r.into ?? '', path.basename(srcAbs))
  fileMap.set(srcAbs, { id: r.id, dest })
}

function resolveTs(specAbs) {
  const noExt = specAbs.replace(/\.js$/, '')
  const candidates = [
    noExt,
    `${noExt}.ts`,
    `${noExt}.tsx`,
    `${noExt}.d.ts`,
    path.join(noExt, 'index.ts'),
  ]
  for (const c of candidates) {
    if (fileMap.has(c)) return c
  }
  return null
}

const unresolved = []
const deps = new Map()

function rewrite(text, srcAbs, destAbs) {
  const current = fileMap.get(srcAbs)
  const replaceSpec = (quote, spec) => {
    if (spec.includes('generated/prisma-agent-client')) {
      const list = deps.get(current.id) ?? new Set()
      if (current.id !== 'host') list.add('host')
      deps.set(current.id, list)
      return `${quote}@desktop/host/generated/prisma-agent-client${quote}`
    }
    const packageAlias = {
      '@waw/llm-compat': 'llm-compat',
      '@waw/shared-types': 'shared-types',
      '@waw/logger': 'logger',
    }[spec]
    if (packageAlias) {
      if (packageAlias !== current.id) {
        const list = deps.get(current.id) ?? new Set()
        list.add(packageAlias)
        deps.set(current.id, list)
      }
      return `${quote}@desktop/${packageAlias}${quote}`
    }
    if (!spec.startsWith('.')) return `${quote}${spec}${quote}`
    const resolved = resolveTs(path.resolve(path.dirname(srcAbs), spec))
    if (!resolved) {
      unresolved.push(`${path.relative(repo, srcAbs)} -> ${spec}`)
      return `${quote}${spec}${quote}`
    }
    const target = fileMap.get(resolved)
    if (target.id === current.id) {
      let rel = path.relative(path.dirname(destAbs), target.dest).replace(/\\/g, '/')
      rel = rel.replace(/\.d\.ts$/, '').replace(/\.ts$/, '')
      if (!rel.startsWith('.')) rel = `./${rel}`
      return `${quote}${rel}${quote}`
    }
    let within = path
      .relative(path.join(modulesRoot, target.id, 'src'), target.dest)
      .replace(/\\/g, '/')
    within = within.replace(/\.d\.ts$/, '').replace(/\.ts$/, '')
    const list = deps.get(current.id) ?? new Set()
    list.add(target.id)
    deps.set(current.id, list)
    return `${quote}@desktop/${target.id}/${within}${quote}`
  }
  return text.replace(
    /((?:from\s+)|(?:import\s*\(\s*)|(?:import\s+))(['"])([^'"]+)\2/g,
    (full, lead, quote, spec) => `${lead}${replaceSpec(quote, spec)}`,
  )
}

for (const srcAbs of copied) {
  const { dest } = fileMap.get(srcAbs)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  let text = fs.readFileSync(srcAbs, 'utf8')
  if (srcAbs.endsWith('.ts')) text = rewrite(text, srcAbs, dest)
  fs.writeFileSync(dest, text)
}

const prismaSrc = path.join(repo, 'services/agent-service/prisma')
const prismaDest = path.join(modulesRoot, 'host', 'prisma')
if (fs.existsSync(prismaSrc)) fs.cpSync(prismaSrc, prismaDest, { recursive: true })

for (const id of new Set(sources.map((s) => s.id))) {
  const dir = path.join(modulesRoot, id)
  const depends = [...(deps.get(id) ?? [])].sort()
  const pkg = {
    name: `@desktop/${id}`,
    private: true,
    type: 'module',
    exports: { '.': './src/index.ts', './*': './src/*' },
    dependencies: Object.fromEntries(depends.map((d) => [`@desktop/${d}`, 'workspace:*'])),
  }
  if (!fs.existsSync(path.join(dir, 'src/index.ts'))) delete pkg.exports['.']
  fs.writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`)
  fs.writeFileSync(
    path.join(dir, 'module.json'),
    `${JSON.stringify({ id, kind: kinds.get(id), dependsOn: depends }, null, 2)}\n`,
  )
}

const summary = {
  files: copied.length,
  modules: [...new Set(sources.map((s) => s.id))],
  unresolved: unresolved.length,
}
fs.writeFileSync(
  path.join(out, 'split-summary.json'),
  `${JSON.stringify({ ...summary, unresolved }, null, 2)}\n`,
)
console.log(JSON.stringify(summary, null, 2))
if (unresolved.length) console.log(unresolved.slice(0, 30).join('\n'))
