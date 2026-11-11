/**
 * Project kind rules shared by the sidebar, timeline, commands and settings.
 *
 * `tree` is a local working tree that also carries an engineering timeline
 * (`.bdynd/`, Git history, netdisk snapshots). It is not remote: tools run on
 * this machine and every "has a working directory" decision must include it.
 * Keeping that decision in one place is what stops the timeline or the netdisk
 * panel from silently treating a tree project as the default project.
 */
import type { Project } from '../types'

export function hasLocalWorkspace(
  project: Pick<Project, 'kind' | 'location'> | null | undefined,
): boolean {
  if (!project) return false
  if (project.kind !== 'local' && project.kind !== 'tree') return false
  return Boolean(project.location.trim())
}

export function projectKindLabel(kind: Project['kind']): string {
  if (kind === 'remote') return '远程工作区'
  if (kind === 'tree') return '工程树项目'
  return '本地工作区'
}
