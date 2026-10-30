import { openPanel } from '../config/panel-state.js'

import { readLlmFileBlock, saveConfig } from '../config/index.js'

import type { PluginControl } from '../plugin/loader.js'

import { resolveConfigDir } from '../config/index.js'

/**
 * The provider catalogue, as the FILE holds it. Reading it can fail (no file yet, an
 * unreadable one), and a panel that cannot open because of that would be worse than a
 * panel showing the one provider the session is already using — which is what an empty
 * block resolves to.
 */
export function readLlmFileBlockSafe(): Parameters<typeof openPanel>[0] {
  try {
    return readLlmFileBlock(resolveConfigDir())
  } catch {
    return {}
  }
}

/** Write the catalogue the panel produced, merged into whatever else the file holds. */
export function saveConfigPatch(
  patch: Record<string, unknown>,
): { ok: true } | { ok: false; reason: string } {
  try {
    return saveConfig(resolveConfigDir(), patch)
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Flip one plugin FILE, resolving the direction from its live state.
 *
 * The direction is read from the loader rather than carried in the intent, for
 * the same reason the hub's toggle resolves its own: two `d` presses on one row
 * must not both be computed from the value on screen when the first one landed.
 */
export async function toggleFile(
  control: PluginControl,
  name: string,
): Promise<{ ok: boolean; reason?: string }> {
  const entry = control.list().find((e) => e.name === name)
  if (!entry) return { ok: false, reason: `no plugin named "${name}"` }
  return entry.state === 'loaded' ? control.disable(name) : control.enable(name)
}

/**
 * Remember which plugin files are off, so the switch survives a restart.
 *
 * Merged into the `plugins` block rather than written whole, so the user's
 * `autoLoad` / `servers` / `storePath` — and anything hand-added beside them —
 * come through the write untouched. A switch that quietly dropped the rest of the
 * file would be a worse bug than the one it fixes.
 */
export function persistDisabledPlugins(
  control: PluginControl,
): { ok: true } | { ok: false; reason: string } {
  const off = control
    .list()
    .filter((e) => e.state === 'disabled')
    .map((e) => e.name)
  return saveConfigPatch({ plugins: { disabledPlugins: off } })
}

/**
 * Leave the process. Ink registers its own exit hook (signal-exit), so the
 * terminal is handed back — including the native caret cli.tsx hides at boot and
 * Ink's per-frame cursor management re-shows on teardown.
 */
export function defaultQuit(): void {
  process.exit(0)
}
