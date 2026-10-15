import type { Session as ApiSession, SessionMessage, WorkspaceProject } from '@waw/shared-types'
import { formatWhen } from '../sidebar/arrange'
import type { ChatMessage, Project, Session, ToolCard } from '../types'

export function projectFromApi(ws: WorkspaceProject): Project {
  return {
    id: ws.id,
    name: ws.name,
    kind: ws.remoteTargetId ? 'remote' : 'local',
    location: ws.primaryRoot,
    pinned: false,
    archived: Boolean(ws.archived),
    createdAt: Date.parse(ws.createdAt) || Date.now(),
  }
}

export function sessionFromApi(row: ApiSession, messages: ChatMessage[] = []): Session {
  const updatedAt = Date.parse(row.updatedAt) || Date.now()
  const createdAt = Date.parse(row.createdAt) || updatedAt
  return {
    id: row.id,
    projectId: row.workspaceId ?? 'default',
    title: row.title || '新会话',
    when: formatWhen(updatedAt),
    createdAt,
    updatedAt,
    pinned: false,
    archived: Boolean(row.archived),
    messages: messages.map((m) => ({ ...m, thinking: m.thinking ?? [] })),
    bodyLoaded: true,
    slot: null,
    streamText: '',
    streamFading: false,
    readySurfaces: [],
    activeSurface: null,
    draft: '',
  }
}

function toolCardsFromBlocks(msg: SessionMessage): ToolCard[] {
  const tools: ToolCard[] = []
  for (const block of msg.blocks ?? []) {
    if (block.kind !== 'tool') continue
    const run = block.run
    tools.push({
      id: run.callId,
      name: run.tool,
      description: run.tool,
      status: run.status === 'running' ? 'running' : 'done',
      args: typeof run.args === 'string' ? run.args : JSON.stringify(run.args ?? {}),
      result: typeof run.result === 'string' ? run.result : JSON.stringify(run.result ?? ''),
      surface: 'console',
    })
  }
  return tools
}

export function chatMessagesFromApi(messages: SessionMessage[]): ChatMessage[] {
  return messages
    .filter((msg) => msg.role === 'user' || msg.role === 'assistant')
    .map((msg) => {
      const thinking =
        msg.blocks
          ?.filter((b): b is Extract<typeof b, { kind: 'thinking' }> => b.kind === 'thinking')
          .map((b) => ({
            id: b.id,
            text: b.text,
            status: b.status,
            startedAt: b.startedAt,
            finishedAt: b.finishedAt,
          })) ?? []
      return {
        id: msg.id,
        role: msg.role as 'user' | 'assistant',
        text: msg.text,
        tools: toolCardsFromBlocks(msg),
        thinking,
      }
    })
}
