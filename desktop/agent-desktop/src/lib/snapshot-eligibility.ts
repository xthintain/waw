/**
 * Whether the open conversation can be stored into a project's timeline.
 *
 * The host's rule is about working directories, not project ids: a conversation
 * that has never run inside a project (the default project, whose root is the
 * host's own workspace) is adoptable by whichever project snapshots it, and the
 * host rebinds it to that root. A conversation bound to another local project —
 * or to a remote host — must be refused: the timeline node would later restore
 * files and a transcript that describe somewhere else.
 *
 * The desktop used to compare `session.projectId` with the project's id and
 * refuse everything else, so a conversation still sitting in 默认项目 could not
 * be snapshotted into the project it was actually being used for.
 */
import type { Project, Session } from '../types'

export type SnapshotSessionPlan =
  | {
      ok: true
      /** The snapshot will bind this conversation to the target project. */
      adopt: boolean
    }
  | { ok: false; reason: string }

export function snapshotSessionPlan(
  session: Pick<Session, 'projectId'> | null | undefined,
  target: Pick<Project, 'id' | 'name'>,
  projects: Pick<Project, 'id' | 'name' | 'kind' | 'location'>[],
): SnapshotSessionPlan {
  if (!session) return { ok: false, reason: '没有打开的对话：快照要同时保存当前对话。' }
  if (session.projectId === target.id) return { ok: true, adopt: false }

  const owner = projects.find((project) => project.id === session.projectId)
  if (owner?.kind === 'remote') {
    return { ok: false, reason: '这段对话属于远端项目，不能存进本机项目的时间线。' }
  }
  if (owner && owner.location.trim()) {
    return {
      ok: false,
      reason: `当前对话属于「${owner.name}」，先切到「${target.name}」下的对话再快照。`,
    }
  }
  // No working directory of its own (the default project, or a project row
  // that has since disappeared): the host adopts it into the snapshot root.
  return { ok: true, adopt: true }
}
