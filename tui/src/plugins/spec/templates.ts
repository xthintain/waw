/**
 * The Markdown templates a new feature is scaffolded from.
 *
 * Shipped as files rather than string constants for the same reason the skill
 * books are: they are prose with code fences, and a template literal would have
 * to escape every one of them. `tsc` does not copy assets, so the directory is
 * found by walking up to the package root — the same walk works from `src/…`
 * under vitest and from `dist/…` in a built CLI.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const TEMPLATE_DIR = 'templates/spec-kit'

let cachedDir: string | null | undefined

function templateDir(): string | null {
  if (cachedDir !== undefined) return cachedDir
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(dir, TEMPLATE_DIR)
    if (existsSync(candidate)) {
      cachedDir = candidate
      return cachedDir
    }
    dir = dirname(dir)
  }
  cachedDir = null
  return cachedDir
}

export function specTemplatesDir(): string | null {
  return templateDir()
}

export type TemplateName = 'spec' | 'plan' | 'tasks' | 'checklist' | 'constitution'

/** Template text, or null when this build shipped without the directory. */
export function readTemplate(name: TemplateName): string | null {
  const dir = templateDir()
  if (!dir) return null
  const file = join(dir, `${name}-template.md`)
  return existsSync(file) ? readFileSync(file, 'utf8') : null
}
