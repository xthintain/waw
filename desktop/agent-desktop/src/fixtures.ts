import type { TuiTimelineNode } from './agent/tui-types'
import { deriveSyncVitals, type SyncVitals } from './lib/tree-vitals-status'
import type { Project, Session, Step } from './types'

const now = Date.now()

export function makeProject(
  input: Pick<Project, 'name' | 'kind' | 'location'> & { id?: string },
): Project {
  return {
    id: input.id ?? crypto.randomUUID(),
    name: input.name,
    kind: input.kind,
    location: input.location,
    pinned: false,
    archived: false,
    createdAt: Date.now(),
  }
}

export const PROJECTS: Project[] = [
  makeProject({
    id: 'demo',
    name: '示例项目',
    kind: 'local',
    location: '/tmp/demo',
  }),
]

/**
 * Demo timeline for the node-tree workspace when no host is attached.
 *
 * Shaped like a real one — a trunk, a Git branch fork, a manual fork from an
 * older node — so the lane geometry, the fork confirm and the detail panel can
 * be checked in a plain browser (`VITE_DESKTOP_DEMO=1 pnpm dev`).
 */
export const DEMO_TREE_NODES: TuiTimelineNode[] = [
  {
    id: 'demo-n1',
    branch: 'main',
    seq: 1,
    message: '工程树初始化 · 首次快照',
    timeMs: now - 5 * 3_600_000,
    kind: 'native',
    restorable: true,
    sessionId: 's1',
    gitSha: 'a1c9f00d1e2b3c4d',
  },
  {
    id: 'demo-n2',
    parentId: 'demo-n1',
    branch: 'main',
    seq: 2,
    message: '补上登录表单的校验',
    timeMs: now - 3 * 3_600_000,
    kind: 'native',
    restorable: true,
    sessionId: 's2',
    gitSha: 'b2d0a11e2f3c4d5e',
  },
  {
    id: 'demo-n3',
    parentId: 'demo-n1',
    branch: 'feature/settings',
    seq: 1,
    message: 'Git 分支 feature/settings 从 a1c9f00d 分叉',
    timeMs: now - 2 * 3_600_000,
    kind: 'native',
    restorable: true,
    sessionId: null,
    gitSha: 'a1c9f00d1e2b3c4d',
    forkedFrom: { id: 'demo-n1', branch: 'main' },
  },
  {
    id: 'demo-n4',
    parentId: 'demo-n3',
    branch: 'feature/settings',
    seq: 2,
    message: '设置页拆成三段',
    timeMs: now - 70 * 60_000,
    kind: 'native',
    restorable: true,
    sessionId: null,
    gitSha: 'c3e1b22f3a4d5e6f',
  },
  {
    id: 'demo-n5',
    parentId: 'demo-n2',
    branch: 'main',
    seq: 3,
    message: '发布前清理',
    timeMs: now - 12 * 60_000,
    kind: 'native',
    restorable: true,
    sessionId: null,
    gitSha: 'd4f2c33a4b5e6f70',
  },
]

/**
 * Demo netdisk reading for the vitals rail: a three-deep queue whose oldest
 * row keeps failing on HTTP 403. The retry window follows the host's real
 * backoff (2^(attempt-1) s), so the countdown arc shrinks the way it does in
 * production instead of sitting full and dropping at the last second.
 */
export function demoSyncVitals(now: number): SyncVitals {
  const attempt = 3 + (Math.floor(now / 8_000) % 3)
  const window = Math.min(128, 2 ** (attempt - 1)) * 1_000
  return deriveSyncVitals(
    {
      ok: true,
      available: true,
      hasApp: true,
      token: { valid: true },
      sync: {
        pending: 3,
        reason: 'pending_flush',
        project: { bound: true, name: '示例项目' },
        syncDiagnostic: { message: 'HTTP 403 · 网盘拒绝写入', errorKind: 'http', httpStatus: 403 },
        syncAttempt: attempt,
        syncNextRetryMs: now + (window - (now % window)),
        syncCommitId: 'd4f2c33a4b5e6f70',
      },
    },
    now,
  )
}

export function emptySession(
  projectId: string,
  title = '新会话',
  id?: string,
  modelId: string | null = null,
): Session {
  const createdAt = Date.now()
  return {
    id: id ?? crypto.randomUUID(),
    projectId,
    title,
    createdAt,
    updatedAt: createdAt,
    pinned: false,
    archived: false,
    messages: [],
    bodyLoaded: true,
    modelId,
    avgTokPerSec: null,
    slot: null,
    streamText: '',
    streamFading: false,
    readySurfaces: [],
    activeSurface: null,
    surfacePinned: false,
    draft: '',
  }
}

function seedSession(
  projectId: string,
  title: string,
  opts: { updatedAt: number; pinned?: boolean; archived?: boolean },
): Session {
  return {
    ...emptySession(projectId, title),
    createdAt: opts.updatedAt - 3_600_000,
    updatedAt: opts.updatedAt,
    pinned: opts.pinned ?? false,
    archived: opts.archived ?? false,
  }
}

export const SESSIONS: Session[] = [
  seedSession('demo', '整理侧栏会话', { updatedAt: now - 120_000 }),
  seedSession('demo', '新会话', { updatedAt: now - 3_600_000 }),
  seedSession('demo', '旧讨论', { updatedAt: now - 3 * 86_400_000, archived: true }),
]

/** A real unified diff, so the demo's code-changes pane parses it like live data. */
const DEMO_PATCH = `--- a/web/src/sidebar/session-list.tsx
+++ b/web/src/sidebar/session-list.tsx
@@ -18,10 +18,10 @@ export function SessionList({ sessions }: Props) {
   const visible = sessions
     .filter((session) => !session.archived)
     .filter((session) => session.projectId === projectId)
-    .sort((a, b) => b.updatedAt - a.updatedAt)
+    .sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title))

   if (visible.length === 0) {
-    return <EmptyHint text="还没有会话" />
+    return <EmptyHint text="这个项目还没有会话" />
   }
`

const json = (value: unknown): string => JSON.stringify(value, null, 2)

/**
 * Demo replay for the six structured result views (Phase 1/C2).
 *
 * No host means no real tool output, so the cards would otherwise only be
 * verified against hand-written unit fixtures. Sending「结果视图」in the demo
 * session replays one call per family (plus a raw failure), which is what the
 * geometry check at 1440×860 / 960×600 drives.
 */
const RESULT_SHAPE_STEPS: Step[] = [
  {
    type: 'tool',
    name: 'shell::exec',
    description: '跑一遍侧栏相关测试',
    args: 'pnpm -C web test -- sidebar',
    result: json({
      command: 'pnpm -C web test -- sidebar',
      exitCode: 0,
      stdout:
        '✓ test/session-list.test.tsx (24 tests)\n  ✓ sorts by updatedAt (12 ms)\n  ✓ falls back to title (3 ms)\n\nTest Files  1 passed (1)\n     Tests  24 passed (24)\n',
      stderr: '(node:12345) ExperimentalWarning: Type Stripping is an experimental feature\n',
    }),
  },
  {
    type: 'tool',
    name: 'web::search',
    description: '查一下 litegraph 的节点契约',
    args: 'query: litegraph INPUT_TYPES',
    result: json({
      query: 'litegraph INPUT_TYPES',
      count: 2,
      results: [
        {
          title: 'ComfyUI node definitions',
          url: 'https://docs.comfy.org/custom-nodes/backend/overview',
          content: 'INPUT_TYPES / RETURN_TYPES 描述节点入参与返回值，object_info 暴露整图。',
        },
        {
          title: 'litegraph.js API',
          url: 'https://github.com/jagenjo/litegraph.js',
          content: 'A graph node engine and editor for the browser.',
        },
      ],
    }),
  },
  {
    type: 'tool',
    name: 'code::syntax',
    description: '检查刚改的两个文件',
    args: 'path: tui/src/agent',
    result: json({
      ok: false,
      filesChecked: 12,
      diagnostics: [
        {
          file: 'tui/src/agent/runner.ts',
          line: 128,
          column: 7,
          severity: 'error',
          message: "Expected ';' but found '}'",
        },
        {
          file: 'tui/src/agent/runner.ts',
          line: 204,
          column: 1,
          severity: 'warning',
          message: 'Unreachable statement',
        },
      ],
    }),
  },
  {
    type: 'tool',
    name: 'plugin::install',
    description: '装一个 skill 书',
    args: 'ref: x/waw-docs',
    result: json({
      ok: true,
      id: 'waw-docs',
      name: 'waw-docs',
      kind: 'skill',
      status: 'active',
      installPath: '/home/demo/.waw/tui/skills/waw-docs',
      source: 'github',
      ref: 'x/waw-docs',
      files: ['SKILL.md', 'references/style.md'],
      description: '项目文档与风格的速查手册。',
    }),
  },
  {
    type: 'tool',
    name: 'fs::list_dir',
    description: '看一眼工作区根目录',
    args: 'path: .',
    result: json({
      path: '/home/demo/projects/web-agent',
      entries: [
        { name: 'src', isDir: true, size: 4096, modTime: '2026-11-13T07:00:00.000Z' },
        { name: 'docs', isDir: true, size: 4096, modTime: '2026-11-12T09:30:00.000Z' },
        { name: 'README.md', isDir: false, size: 1536, modTime: '2026-11-10T00:00:00.000Z' },
        {
          name: 'pnpm-lock.yaml',
          isDir: false,
          size: 546 * 1024,
          modTime: '2026-11-13T06:12:00.000Z',
        },
      ],
    }),
  },
  {
    type: 'tool',
    name: 'mem::read_graph',
    description: '回忆一下这个项目的约定',
    args: '(无参数)',
    result: json({
      entities: [
        { name: 'web-agent', entityType: 'project', observations: ['monorepo'] },
        { name: 'agent-desktop', entityType: 'project', observations: ['Tauri 壳'] },
        { name: 'xthintain', entityType: 'person', observations: ['维护者'] },
      ],
      relations: [
        { from: 'xthintain', to: 'web-agent', relationType: 'maintains' },
        { from: 'agent-desktop', to: 'web-agent', relationType: 'part-of' },
      ],
    }),
  },
  {
    type: 'tool',
    name: 'plugin::install',
    description: '装一个不存在的包（失败态）',
    args: 'ref: no-such-plugin',
    result: 'skill 目录已存在：/home/demo/.waw/tui/skills/no-such-plugin',
    status: 'error',
  },
  {
    type: 'tool',
    name: 'web::search',
    description: '搜一个不存在的关键词（空态）',
    args: 'query: zzzz-not-a-thing',
    result: json({
      query: 'zzzz-not-a-thing',
      count: 0,
      notice: '无结果，可尝试换关键词或英文',
    }),
  },
]

export function stepsForDraft(text: string): Step[] {
  // Demo-only affordance: one prompt replays every structured result view.
  if (text.includes('结果视图')) {
    return [{ type: 'user', text }, ...RESULT_SHAPE_STEPS]
  }
  return [
    { type: 'user', text },
    { type: 'task', text: '先确认要改的位置，再把结果摊到主画面。' },
    { type: 'body', text: '我按你的说法改一处，并把改动留在右侧。' },
    {
      type: 'tool',
      name: 'fs::read_file',
      description: '按刚才的说法先读一遍要改的文件',
      args: 'path: web/src/sidebar/session-list.tsx',
      result: '读取 42 行。',
      thinking:
        '改动只有一处：侧栏的会话按更新时间排。先把文件读出来，确认没有别的地方也排这个列表，再原地改，免得动到文案。',
    },
    {
      type: 'tool',
      name: 'cmd::apply_patch',
      description: '把会话列表改成按更新时间倒序',
      args: 'path: web/src/sidebar/session-list.tsx',
      result: 'updated web/src/sidebar/session-list.tsx',
      diff: DEMO_PATCH,
      thinking: '排序只看 updatedAt，降序；标题和徽标都不动。',
    },
    {
      type: 'tool',
      name: 'shell::exec',
      description: '跑一遍侧栏相关测试',
      args: 'pnpm test -- sidebar',
      result: '✓ 24 passed (24)',
    },
  ]
}

const TOOL_LABEL: Record<string, string> = {
  'fs::read_file': '读取文件',
  'cmd::apply_patch': '应用补丁',
  'shell::exec': '执行命令',
}

export function toolLabel(name: string): string {
  return TOOL_LABEL[name] ?? name
}
