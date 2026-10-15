import type { Session, WorkspaceProject } from '@waw/shared-types'
import { apiDelete, apiGet, apiPatch, apiPost } from './http'

export const workspacesApi = {
  list: (includeArchived = false) =>
    apiGet<WorkspaceProject[]>(includeArchived ? '/workspaces?includeArchived=1' : '/workspaces'),
  create: (body: { name: string; primaryRoot: string; extraRoots?: string[] }) =>
    apiPost<WorkspaceProject>('/workspaces', body),
  createSession: (workspaceId: string, title?: string) =>
    apiPost<Session>(
      `/workspaces/${encodeURIComponent(workspaceId)}/sessions`,
      title ? { title } : {},
    ),
}

export const sessionsApi = {
  list: (includeArchived = false) =>
    apiGet<Session[]>(includeArchived ? '/sessions?includeArchived=1' : '/sessions'),
  create: (title?: string, workspaceId?: string) =>
    apiPost<Session>('/sessions', {
      ...(title ? { title } : {}),
      ...(workspaceId ? { workspaceId } : {}),
    }),
  updateMeta: (id: string, body: { title?: string; archived?: boolean }) =>
    apiPatch<Session>(`/sessions/${encodeURIComponent(id)}`, body),
  archive: (id: string) => apiPost<Session>(`/sessions/${encodeURIComponent(id)}/archive`),
  unarchive: (id: string) => apiPost<Session>(`/sessions/${encodeURIComponent(id)}/unarchive`),
  remove: (id: string) => apiDelete(`/sessions/${encodeURIComponent(id)}`),
}
