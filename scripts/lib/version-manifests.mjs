/**
 * Pure manifest rewriting for scripts/version.mjs.
 *
 * Kept out of the CLI entry so the Cargo.toml / Cargo.lock rules can be unit
 * tested without running git. Every regex must tolerate CRLF: a Windows
 * checkout (autocrlf) has `\r\n` in Cargo.lock, and a LF-only pattern silently
 * matched nothing — the release commit then shipped a stale lockfile.
 */

/** First `version = "..."` in Cargo.toml (the [package] one). */
export function replaceCargoTomlVersion(toml, version) {
  return toml.replace(/^version\s*=\s*"[^"]+"/m, `version = "${version}"`)
}

/** The `agent-desktop` entry in Cargo.lock, leaving every other package alone. */
export function replaceCargoLockVersion(lock, version) {
  return lock.replace(
    /(\[\[package\]\]\r?\nname = "agent-desktop"\r?\nversion = ")[^"]+(")/,
    `$1${version}$2`,
  )
}
