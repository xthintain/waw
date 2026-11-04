import type { Project, Session, Step } from './types'
import { formatWhen } from './sidebar/arrange'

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
    when: formatWhen(createdAt, createdAt),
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
    when: formatWhen(opts.updatedAt, now),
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

export function stepsForDraft(text: string): Step[] {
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
