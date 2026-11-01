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

export function stepsForDraft(text: string): Step[] {
  return [
    { type: 'user', text },
    { type: 'task', text: '先确认要改的位置，再把结果摊到主画面。' },
    { type: 'body', text: '我按你的说法改一处，并把改动留在右侧。' },
    {
      type: 'tool',
      name: 'fs::write_file',
      description: '按刚才的说法更新文件',
      args: 'path: —',
      result: '已写入一版修改。',
      surface: 'diff',
      thinking:
        '改动只有一处：侧栏的会话按更新时间排。先把文件读出来，确认没有别的地方也排这个列表，再原地改，免得动到文案。',
    },
    {
      type: 'tool',
      name: 'browser::console',
      description: '核对控制台没有新增报错',
      args: 'level: error',
      result: '[ok] 0 error',
      surface: 'console',
      thinking: '改完先看控制台有没有新报错，再决定要不要继续。',
    },
    {
      type: 'tool',
      name: 'model::design',
      description: '把这次改动补进模型',
      args: 'field: —',
      result: '已更新模型。',
      surface: 'model',
    },
    {
      type: 'tool',
      name: 'browser::open',
      description: '打开页面并等待渲染',
      args: 'url: /',
      result: '页面已打开。',
      surface: 'browser',
    },
  ]
}

const TOOL_LABEL: Record<string, string> = {
  'fs::write_file': '写入文件',
  'browser::open': '打开页面',
  'browser::console': '读取控制台',
  'model::design': '模型设计',
}

export function toolLabel(name: string): string {
  return TOOL_LABEL[name] ?? name
}
