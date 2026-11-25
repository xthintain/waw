/**
 * The remote half of the workspace snapshot.
 *
 * A remote workspace's files are on another machine, so the captures run there
 * — through the same `exec` channel every remote tool already uses. Two shapes:
 *
 * - a git workspace becomes two trees in a private `GIT_DIR` (the project's
 *   objects are borrowed through `alternates`), diffed with `--numstat`;
 * - anything else becomes two stat manifests, compared on the host, with only
 *   the CHANGED rows coming back — an `exec` result is capped at 512 KiB, and a
 *   full manifest of a large workspace is several times that.
 *
 * The scripts are POSIX sh and write everything under `~/.waw/snapshots`, so a
 * run leaves the workspace itself untouched.
 */
import { createHash } from 'node:crypto'
import { shQuote } from '../remote/paths.js'
import type { FileEditDelta } from '../file-edit-ledger.js'
import { rowFor, type LineMeasure } from './rows.js'

export interface RemoteShell {
  exec(
    command: string,
    opts?: { cwd?: string; timeoutMs?: number; shell?: 'posix' },
  ): Promise<{ stdout: string; stderr: string; exitCode: number }>
  /** Shells the host offers; the tracker asks when the run beats the bind's ping. */
  shellCapabilities?(): Promise<import('../remote/capabilities.js').RemoteCapabilities | null>
}

const SNAPSHOT_ROOT = '"${WAW_SNAPSHOT_DIR:-${HOME:-.}/.waw/snapshots}"'
const EXEC_TIMEOUT_MS = 60_000

/** One store per session, so two runs in a project keep separate baselines. */
function keyFor(root: string, sessionId?: string): string {
  const scope = sessionId?.trim() ? `${root}\0${sessionId.trim()}` : root
  return createHash('sha1').update(scope).digest('hex').slice(0, 16)
}

async function run(
  shell: RemoteShell,
  script: string,
  root: string,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  // These scripts are POSIX sh. On a Windows remote the agent runs them through
  // Git Bash; a POSIX host ignores the choice (it is already the default).
  return await shell.exec(script, { cwd: root, timeoutMs: EXEC_TIMEOUT_MS, shell: 'posix' })
}

// ── git ──────────────────────────────────────────────────────────────────

function gitCaptureScript(root: string, key: string, state: 'a' | 'b'): string {
  return `set -u
root=${shQuote(root)}
snap=${SNAPSHOT_ROOT}
store="$snap/git-${key}"
mkdir -p "$store" || exit 11
worktree=$(git -C "$root" rev-parse --show-toplevel 2>/dev/null) || exit 12
case "$root" in
  "$worktree") scope=. ;;
  "$worktree"/*) scope=\${root#"$worktree"/} ;;
  *) exit 13 ;;
esac
# Pathspecs are resolved against the current directory, so the capture has to
# run from the worktree root — otherwise a workspace below it would look for
# "$scope/$scope".
cd "$worktree" || exit 13
gitdir=$(git -C "$root" rev-parse --absolute-git-dir 2>/dev/null) || gitdir=
common=$(git -C "$root" rev-parse --git-common-dir 2>/dev/null) || common=
case "$common" in
  /*) exclude_src="$common/info/exclude" ;;
  ?*) exclude_src="$root/$common/info/exclude" ;;
  *) exclude_src= ;;
esac
# The private store's own info/exclude is what --exclude-standard reads, never
# the project's: a tree project keeps .bdynd/ only in that file, so without the
# mirror the timeline's SQLite WAL and pending blocks read as the agent's work.
# The app's own directories are excluded whatever the project declares.
mkdir -p "$store/info" || exit 17
{
  if [ -n "$exclude_src" ] && [ -f "$exclude_src" ]; then cat "$exclude_src" || :; fi
  printf '.bdynd/\\n.waw/\\n'
} > "$store/info/exclude" || exit 17
if [ -f "$store/index" ]; then
  # A store outlives the run, so an index written before this rule still
  # tracks those paths; drop them once rather than reporting every WAL write.
  GIT_DIR="$store" GIT_WORK_TREE="$worktree" git ls-files -z 2>/dev/null \\
    | tr '\\000' '\\n' | grep -E '^(\\.bdynd|\\.waw)/' | tr '\\n' '\\000' > "$store/drop.nul" || :
  if [ -s "$store/drop.nul" ]; then
    GIT_DIR="$store" GIT_WORK_TREE="$worktree" git update-index --force-remove -z --stdin \\
      < "$store/drop.nul" || :
  fi
  rm -f "$store/drop.nul"
fi
if [ ! -f "$store/HEAD" ]; then
  GIT_DIR="$store" git init --quiet >/dev/null 2>&1 || exit 14
  if [ -n "$common" ]; then
    case "$common" in /*) ;; *) common="$root/$common" ;; esac
    mkdir -p "$store/objects/info" || exit 15
    printf '%s\\n' "$common/objects" > "$store/objects/info/alternates" || exit 15
    if [ -n "$gitdir" ] && [ -f "$gitdir/index" ]; then
      cp -p "$gitdir/index" "$store/index" 2>/dev/null || rm -f "$store/index"
    fi
  fi
fi
tmp="$store/index-${state}.$$"
rm -f "$tmp"
if [ -f "$store/index" ]; then cp -p "$store/index" "$tmp" 2>/dev/null || rm -f "$tmp"; fi
export GIT_DIR="$store" GIT_WORK_TREE="$worktree" GIT_INDEX_FILE="$tmp"
capture() {
  git --literal-pathspecs diff-files --name-only -z -- "$scope" > "$store/changed-${state}.nul" || return 1
  git --literal-pathspecs ls-files --others --exclude-standard -z -- "$scope" > "$store/untracked-${state}.nul" || return 1
  if [ -s "$store/changed-${state}.nul" ] || [ -s "$store/untracked-${state}.nul" ]; then
    cat "$store/changed-${state}.nul" "$store/untracked-${state}.nul" | git update-index --add --remove --replace -z --stdin || return 1
  fi
  git write-tree || return 1
}
tree=$(capture) || {
  rm -f "$store/index" "$tmp"
  tree=$(capture) || exit 16
}
mv -f "$tmp" "$store/index" 2>/dev/null || rm -f "$tmp"
printf '%s\\n' "$tree"
printf '%s\\n' "$scope"
`
}

function gitDiffScript(key: string, a: string, b: string): string {
  return `set -u
snap=${SNAPSHOT_ROOT}
store="$snap/git-${key}"
git --git-dir="$store" diff --numstat -z -M ${shQuote(a)} ${shQuote(b)}
`
}

export class RemoteGitSnapshot {
  private readonly key: string
  private treeA: string | null = null
  /** The workspace as a pathspec inside the git worktree (`.` when equal). */
  private scope = '.'

  constructor(
    private readonly shell: RemoteShell,
    private readonly root: string,
    sessionId?: string,
  ) {
    this.key = keyFor(root, sessionId)
  }

  async begin(): Promise<void> {
    const first = await this.capture('a')
    this.treeA = first.tree
    this.scope = first.scope
  }

  async end(): Promise<FileEditDelta[]> {
    if (!this.treeA) return []
    const second = await this.capture('b')
    const result = await run(
      this.shell,
      gitDiffScript(this.key, this.treeA, second.tree),
      this.root,
    )
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `remote git diff exit ${result.exitCode}`)
    }
    const truncated = result.stdout.includes('…[truncated]')
    const text = truncated
      ? result.stdout.slice(0, result.stdout.lastIndexOf('…[truncated]'))
      : result.stdout
    const rows = parseRemoteNumstat(text, (path) => displayGitPath(this.scope, path))
    if (truncated) rows.push({ path: '…其余改动未逐条列出', added: 0, removed: 0, unknown: true })
    return rows
  }

  private async capture(state: 'a' | 'b'): Promise<{ tree: string; scope: string }> {
    const result = await run(this.shell, gitCaptureScript(this.root, this.key, state), this.root)
    const lines = result.stdout.trim().split('\n').filter(Boolean)
    const scope = lines.pop() ?? '.'
    const tree = lines.pop() ?? ''
    if (result.exitCode !== 0 || !/^[0-9a-f]{40,64}$/.test(tree)) {
      throw new Error(result.stderr.trim() || `remote git capture exit ${result.exitCode}`)
    }
    return { tree, scope }
  }
}

/** A worktree-relative path, shown from the workspace root. */
function displayGitPath(scope: string, path: string): string | null {
  const clean = path.replace(/^\.\//, '')
  if (!scope || scope === '.') return clean
  const prefix = `${scope}/`
  return clean.startsWith(prefix) ? clean.slice(prefix.length) : null
}

function parseRemoteNumstat(
  output: string,
  display: (path: string) => string | null,
): FileEditDelta[] {
  const tokens = output.split('\0')
  const rows: FileEditDelta[] = []
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] ?? ''
    if (!token) continue
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(token)
    if (!match) continue
    let path = match[3] ?? ''
    if (path === '') {
      path = tokens[i + 2] ?? tokens[i + 1] ?? ''
      i += 2
    }
    if (!path) continue
    const shown = display(path)
    if (!shown) continue
    const added = match[1] === '-' ? null : Number(match[1])
    const removed = match[2] === '-' ? null : Number(match[2])
    if (added === null || removed === null) {
      rows.push({ path: shown, added: 0, removed: 0, unknown: true })
      continue
    }
    rows.push({ path: shown, added, removed })
  }
  return rows
}

// ── manifest ─────────────────────────────────────────────────────────────

const LINE_FILE_BYTES = 2 << 20
const LINE_FILE_LIMIT = 2000
const LINE_TOTAL_BYTES = 64 << 20
const MAX_CHANGED_ROWS = 1000

const IGNORED_DIRS = [
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  'target',
  'dist',
  'build',
  'coverage',
  '.waw',
  '.bdynd',
  '.codemap',
]

/** The candidate-file listing: git's own set, or a pruned walk for a plain directory. */
function listFilesCommand(state: 'a' | 'b'): string {
  const pruned = IGNORED_DIRS.map((dir) => `-name ${shQuote(dir)}`).join(' -o ')
  return `if git -C "$root" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git -C "$root" ls-files -z --cached --others --exclude-standard > "$store/files.nul" || exit 13
else
  find . \\( ${pruned} \\) -prune -o -type f -print0 > "$store/files.nul" || exit 14
fi
# %y (not %Y) carries nanoseconds: a same-size rewrite inside one second is a
# real edit, and second granularity would miss exactly the sed/edit-then-rerun
# case this snapshot exists for.
xargs -0 -r stat -c "%s\${tab}%y\${tab}%n" < "$store/files.nul" > "$store/stat.raw" 2>/dev/null
LC_ALL=C awk -F"$tab" -v OFS="$tab" 'NF==3 { sub(/^\\.\\//, "", $3); print }' "$store/stat.raw" | LC_ALL=C sort -t "$tab" -k3,3 > "$store/${state}.tsv"
`
}

/**
 * Logical line counts per file, the convention `git diff --numstat` and the
 * local manifest use: a last line without a newline still counts, and an empty
 * file is 0 rather than unmeasured. (`wc -l` answers neither question.)
 */
function lineCountsCommand(list: string, out: string): string {
  return `xargs -0 -r grep -acH '' -- < ${list} 2>/dev/null | LC_ALL=C awk -F: -v OFS="$tab" '{ n=$NF; sub(/:[0-9]+$/, "", $0); print $0, n }' | LC_ALL=C sort -t "$tab" -k1,1 > ${out}`
}

function manifestBeginScript(root: string, key: string): string {
  return `set -u
root=${shQuote(root)}
snap=${SNAPSHOT_ROOT}
store="$snap/manifest-${key}"
mkdir -p "$store" || exit 11
cd "$root" || exit 12
tab=$(printf '\\t')
${listFilesCommand('a')}
LC_ALL=C sort -t "$tab" -k2,2r "$store/a.tsv" | LC_ALL=C awk -F"$tab" \\
  -v max=${LINE_FILE_BYTES} -v files=${LINE_FILE_LIMIT} -v total=${LINE_TOTAL_BYTES} \\
  '{ if (n >= files) exit; if ($1 > max || $1 <= 0) next; if (bytes + $1 > total) exit; bytes += $1; n++; print $3 }' \\
  > "$store/hot.txt"
tr '\\n' '\\0' < "$store/hot.txt" > "$store/hot.nul"
${lineCountsCommand('"$store/hot.nul"', '"$store/lines-a.tsv"')}
wc -l < "$store/a.tsv" | tr -d ' '
`
}

function manifestEndScript(root: string, key: string): string {
  return `set -u
root=${shQuote(root)}
snap=${SNAPSHOT_ROOT}
store="$snap/manifest-${key}"
[ -f "$store/a.tsv" ] || exit 15
cd "$root" || exit 12
tab=$(printf '\\t')
${listFilesCommand('b')}
LC_ALL=C join -t "$tab" -1 3 -2 3 -a 1 -a 2 -e '-' -o '0,1.1,1.2,2.1,2.2' "$store/a.tsv" "$store/b.tsv" > "$store/joined.tsv"
LC_ALL=C awk -F"$tab" '($2=="-" && $4!="-") || ($4=="-" && $2!="-") || $2!=$4 || $3!=$5 { if ($4!="-") print $1 }' "$store/joined.tsv" | tr '\\n' '\\0' > "$store/after.nul"
${lineCountsCommand('"$store/after.nul"', '"$store/after-lines.tsv"')}
LC_ALL=C awk -F"$tab" -v tab="$tab" -v la="$store/lines-a.tsv" -v af="$store/after-lines.tsv" -v cap=${MAX_CHANGED_ROWS} '
  BEGIN {
    while ((getline l < la) > 0) { split(l, p, tab); before[p[1]] = p[2] }
    while ((getline l < af) > 0) { split(l, p, tab); after[p[1]] = p[2] }
  }
  {
    path = $1; sa = $2; ma = $3; sb = $4; mb = $5
    if (sa == "-" && sb != "-") status = "A"
    else if (sb == "-" && sa != "-") status = "D"
    else if (sa != sb || ma != mb) status = "M"
    else next
    seen++
    if (seen > cap) { more++; next }
    b = (path in before) ? before[path] : "-"
    a = (path in after) ? after[path] : "-"
    print status tab b tab a tab path
  }
  END { if (more > 0) print "#MORE" tab "-" tab "-" tab more }
' "$store/joined.tsv"
`
}

function measure(raw: string): LineMeasure {
  const value = raw.trim()
  if (value === '-') return 'unknown'
  if (/^\d+$/.test(value)) return { lines: Number(value) }
  return 'unknown'
}

export class RemoteManifestSnapshot {
  private readonly key: string

  constructor(
    private readonly shell: RemoteShell,
    private readonly root: string,
    sessionId?: string,
  ) {
    this.key = keyFor(root, sessionId)
  }

  async begin(): Promise<void> {
    const result = await run(this.shell, manifestBeginScript(this.root, this.key), this.root)
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `remote manifest begin exit ${result.exitCode}`)
    }
  }

  async end(): Promise<FileEditDelta[]> {
    const result = await run(this.shell, manifestEndScript(this.root, this.key), this.root)
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `remote manifest end exit ${result.exitCode}`)
    }
    return parseManifestRows(result.stdout)
  }
}

export function parseManifestRows(output: string): FileEditDelta[] {
  const rows: FileEditDelta[] = []
  for (const line of output.split('\n')) {
    if (!line.trim()) continue
    const fields = line.split('\t')
    const status = fields[0] ?? ''
    if (status === '#MORE') {
      const count = Number(fields[3] ?? 0)
      if (count > 0) {
        rows.push({ path: `…其余 ${count} 个文件未逐条列出`, added: 0, removed: 0, unknown: true })
      }
      continue
    }
    const path = fields[3] ?? ''
    if (!path) continue
    if (status === 'A') {
      const row = rowFor(path, 'missing', measure(fields[2] ?? '-'))
      if (row) rows.push(row)
      continue
    }
    if (status === 'D') {
      const row = rowFor(path, measure(fields[1] ?? '-'), 'missing')
      if (row) rows.push(row)
      continue
    }
    if (status === 'M') {
      const row = rowFor(path, measure(fields[1] ?? '-'), measure(fields[2] ?? '-'))
      if (row) rows.push(row)
    }
  }
  return rows
}
