/**
 * Remote shell commands, per OS flavor.
 *
 * Everything the router runs through `exec` is a command STRING, and the string
 * has to be written in the shell the remote worker uses: a POSIX shell on Linux
 * and macOS, PowerShell on Windows. Paths stay in the canonical forward-slash
 * form (`C:/ws`, `/data/ws`); PowerShell cmdlets accept it, and `-LiteralPath`
 * keeps a `[` or `$` in a filename from being read as a wildcard or variable.
 *
 * The POSIX branches are byte-for-byte what this module emitted before Windows
 * support; the existing tests assert those strings.
 */
import { normalizeRemoteRoot, psQuote, type RemoteFlavor } from './flavor.js'
import { shQuote } from './paths.js'

export function quoteRemote(flavor: RemoteFlavor, value: string): string {
  return flavor === 'windows' ? psQuote(value) : shQuote(value)
}

export function mkdirCommand(flavor: RemoteFlavor, path: string): string {
  if (flavor === 'windows') {
    // `New-Item` has no -LiteralPath (a `[` in the path would be a wildcard);
    // CreateDirectory is literal and idempotent.
    return `[IO.Directory]::CreateDirectory(${psQuote(path)}) | Out-Null`
  }
  return `mkdir -p -- ${shQuote(path)}`
}

export function removeCommand(flavor: RemoteFlavor, path: string, recursive: boolean): string {
  if (flavor === 'windows') {
    return `Remove-Item -LiteralPath ${psQuote(path)} -Force${recursive ? ' -Recurse' : ''}`
  }
  return `${recursive ? 'rm -rf' : 'rm -f'} -- ${shQuote(path)}`
}

export function removeFileCommand(flavor: RemoteFlavor, path: string): string {
  return removeCommand(flavor, path, false)
}

export function moveCommand(flavor: RemoteFlavor, from: string, to: string): string {
  if (flavor === 'windows') {
    return `Move-Item -LiteralPath ${psQuote(from)} -Destination ${psQuote(to)} -Force`
  }
  return `mv -- ${shQuote(from)} ${shQuote(to)}`
}

/** `git -C <root> apply …` — the same git invocation, quoted for each shell. */
export function gitApplyCommand(
  flavor: RemoteFlavor,
  root: string,
  patchPath: string,
  extra: readonly string[] = [],
): string {
  // Keep the exact POSIX spelling (the empty `extra` leaves the historical
  // double space) so existing command-string assertions stay meaningful.
  return `git -C ${quoteRemote(flavor, root)} apply --whitespace=nowarn ${extra.join(' ')} ${quoteRemote(flavor, patchPath)}`
}

/** The patch scratch file sits in the workspace root on either OS. */
export function patchFilePath(root: string, id: string): string {
  const base = normalizeRemoteRoot(root)
  return `${base.endsWith('/') ? base : `${base}/`}.waw-remote-patch-${id}.patch`
}
