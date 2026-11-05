// feed/parallel/shell-resources.ts — which shell commands share a build cache.
//
// Conservative on purpose: one `toolchain` lock covers build, test and
// package-manager work. Splitting it into build/test locks would let two
// processes touch the same incremental cache, which is exactly the corruption
// this feature exists to prevent. A project with a real need for concurrency
// can claim a narrower resource explicitly.

export const TOOLCHAIN_RESOURCE = 'toolchain'

const BUILD = [
  /\btsc\b/,
  /\bvite\s+build\b/,
  /\bnext\s+build\b/,
  /\b(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?build\b/,
  /\bcargo\s+build\b/,
  /\bgo\s+build\b/,
  /\bmake\b/,
  /\bcmake\s+--build\b/,
  /\bmvn\b/,
  /\bgradle\b/,
  /\bdotnet\s+build\b/,
  /\bdocker\s+build\b/,
  /\besbuild\b/,
  /\brollup\b/,
  /\bwebpack\b/,
]

const TEST = [
  /\bvitest\b/,
  /\bjest\b/,
  /\bpytest\b/,
  /\bgo\s+test\b/,
  /\bcargo\s+test\b/,
  /\b(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?test\b/,
  /\bplaywright\s+test\b/,
  /\bmocha\b/,
  /\bava\b/,
]

const INSTALL = [
  /\b(?:pnpm|npm|yarn|bun)\s+(?:install|ci|add|remove|update|upgrade|dedupe|prune)\b/,
  /\bcargo\s+(?:add|install|update)\b/,
  /\bgo\s+(?:get|install)\b/,
  /\bpip(?:3)?\s+install\b/,
  /\bpoetry\s+(?:install|add)\b/,
  /\bcomposer\s+(?:install|require|update)\b/,
  /\bdeno\s+(?:install|cache)\b/,
]

/** The shared resource this command needs, or null when it is ordinary work. */
export function shellResourceOf(command: string): string | null {
  const text = command.trim()
  if (!text) return null
  if (BUILD.some((re) => re.test(text))) return TOOLCHAIN_RESOURCE
  if (TEST.some((re) => re.test(text))) return TOOLCHAIN_RESOURCE
  if (INSTALL.some((re) => re.test(text))) return TOOLCHAIN_RESOURCE
  return null
}
