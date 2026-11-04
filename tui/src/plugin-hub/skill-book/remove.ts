/**
 * Remove an installed skill book's directory.
 *
 * The id is the only handle a caller has, so deletion is fenced the same way a
 * read is: the resolved directory must be a DIRECT child of the skills root. A
 * symlink planted in the root (pointing at, say, the user's home) therefore
 * deletes the link, never its target.
 */
import { existsSync, realpathSync, rmSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'

/** True when something was removed; false when the directory was already gone. */
export function removeSkillDir(id: string, skillsDir: string): boolean {
  if (!isPlainId(id)) throw new Error(`非法的 skill id：${id}`)
  const target = join(skillsDir, id)
  if (!existsSync(target)) return false
  if (!existsSync(skillsDir)) return false

  const realRoot = realpathSync(skillsDir)
  const realTarget = realpathSync(target)
  if (
    realTarget === realRoot ||
    !realTarget.startsWith(`${realRoot}${sep}`) ||
    dirname(realTarget) !== realRoot
  ) {
    throw new Error(`拒绝删除 skills 目录之外的路径：${target}`)
  }

  rmSync(realTarget, { recursive: true, force: true })
  return true
}

/** One path segment: no separators, no `.`/`..`, no NUL. */
function isPlainId(id: string): boolean {
  return Boolean(id) && id !== '.' && id !== '..' && !/[/\\\0]/.test(id)
}
