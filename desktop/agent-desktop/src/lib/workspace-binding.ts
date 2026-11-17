/**
 * Which workspace a turn should bind, from what the sidebar knows.
 *
 * The project is the source of truth: its location is the conversation's root,
 * and the default project (no location) means "whatever the host is set to".
 *
 * What must NOT happen is interpreting "I could not find the project" as the
 * default project. Both cases look like an empty location, but only one of them
 * is a user decision — the other is a project list that has not loaded yet (or
 * a session the client has not hydrated). Clearing on that would drop the remote
 * binding a conversation is using and run the turn in the host's own directory,
 * which is exactly the "conversation silently switched machines" bug.
 */
export interface BindableSession {
  id: string
  projectId: string
}

export interface BindableProject {
  id: string
  location: string
}

export type WorkspaceBindingPlan =
  /** Bind this root (remote `ssh://…` or an absolute local path). */
  | { action: 'set'; location: string }
  /** The default project: let the host use its configured workspace. */
  | { action: 'clear' }
  /** We do not know the project; leave whatever binding the host already has. */
  | { action: 'keep'; reason: 'unknown-session' | 'unknown-project' }

export function workspaceBindingPlan(
  sessions: readonly BindableSession[],
  projects: readonly BindableProject[],
  liveId: string,
  sourceId: string,
): WorkspaceBindingPlan {
  const projectId =
    sessions.find((item) => item.id === liveId)?.projectId ??
    sessions.find((item) => item.id === sourceId)?.projectId
  if (!projectId) return { action: 'keep', reason: 'unknown-session' }
  const project = projects.find((item) => item.id === projectId)
  if (!project) return { action: 'keep', reason: 'unknown-project' }
  const location = project.location.trim()
  return location ? { action: 'set', location } : { action: 'clear' }
}
