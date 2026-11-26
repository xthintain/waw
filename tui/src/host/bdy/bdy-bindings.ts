// Which conversation belongs to which timeline node.
//
// The blob's `sessionId` is PROVENANCE (which conversation was copied at
// snapshot time), not the node's identity: reusing it would write a restored
// copy over the very conversation the user is in. The node's own conversation
// is recorded here, in `<configDir>/tree-sessions.json`, and restore targets
// that id — or a fresh one when there is no row yet.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { renameWithRetry } from '../../local/atomic-rename.js'

export const BINDINGS_FILE = 'tree-sessions.json'

/** Session ids are filenames; nothing outside this alphabet may reach the disk. */
const SESSION_ID_RE = /^[A-Za-z0-9_-]{8,64}$/

type BindingsFile = {
  version: 1
  /** `${root}\u0000${commitId}` → sessionId */
  nodes: Record<string, string>
}

function keyOf(root: string, commitId: string): string {
  return `${root}\u0000${commitId}`
}

export function isSessionId(value: string): boolean {
  return SESSION_ID_RE.test(value)
}

function pathOf(configDir: string): string {
  return join(configDir, BINDINGS_FILE)
}

async function readFileSafe(configDir: string): Promise<BindingsFile> {
  try {
    const raw = JSON.parse(await readFile(pathOf(configDir), 'utf8')) as unknown
    if (
      raw &&
      typeof raw === 'object' &&
      (raw as BindingsFile).version === 1 &&
      (raw as BindingsFile).nodes &&
      typeof (raw as BindingsFile).nodes === 'object'
    ) {
      return raw as BindingsFile
    }
  } catch {
    /* missing or corrupt: an empty map is the safe reading */
  }
  return { version: 1, nodes: {} }
}

/** One write at a time, so two snapshots cannot lose each other's row. */
const chains = new Map<string, Promise<unknown>>()

async function mutate(configDir: string, change: (file: BindingsFile) => void): Promise<void> {
  const previous = chains.get(configDir) ?? Promise.resolve()
  const next = previous.then(async () => {
    const file = await readFileSafe(configDir)
    change(file)
    await mkdir(configDir, { recursive: true })
    const path = pathOf(configDir)
    const tmp = `${path}.tmp`
    await writeFile(tmp, `${JSON.stringify(file, null, 2)}\n`, 'utf8')
    await renameWithRetry(tmp, path)
  })
  chains.set(
    configDir,
    next.catch(() => undefined),
  )
  await next
}

export async function bindingFor(
  configDir: string,
  root: string,
  commitId: string,
): Promise<string | null> {
  const file = await readFileSafe(configDir)
  const id = file.nodes[keyOf(root, commitId)]
  return id && isSessionId(id) ? id : null
}

export async function bindNode(
  configDir: string,
  root: string,
  commitId: string,
  sessionId: string,
): Promise<void> {
  if (!isSessionId(sessionId)) return
  await mutate(configDir, (file) => {
    file.nodes[keyOf(root, commitId)] = sessionId
  })
}

/** Every node of one root and the session it owns (restore run guards). */
export async function bindingsForRoot(
  configDir: string,
  root: string,
): Promise<Record<string, string>> {
  const file = await readFileSafe(configDir)
  const prefix = `${root}\u0000`
  const out: Record<string, string> = {}
  for (const [key, sessionId] of Object.entries(file.nodes)) {
    if (!key.startsWith(prefix) || !isSessionId(sessionId)) continue
    out[key.slice(prefix.length)] = sessionId
  }
  return out
}
