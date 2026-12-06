import type { RemoteCapabilities } from './capabilities.js'

export interface RemoteExecResult {
  stdout: string
  stderr: string
  exitCode: number
}

export interface RemoteStat {
  path: string
  size: number
  isDir: boolean
  mode: string
  modTime: string
}

export interface RemoteDirEntry {
  name: string
  isDir: boolean
  size?: number
  modTime?: string
}

export type RemoteLineCount =
  { lines: number } | { reason: 'missing' | 'not-file' | 'too-large' | 'error' }

export type RemoteJobState = 'running' | 'done' | 'failed' | 'killed'

export interface RemoteJobStatus {
  jobId: string
  state: RemoteJobState
  exitCode: number
  pid?: number
  startedAt?: string
  endedAt?: string
}

export interface RemoteJobChunk {
  stdout: string
  stderr: string
  outNext: number
  errNext: number
  state: RemoteJobState
  exitCode: number
}

export type RemoteShellChoice = 'auto' | 'powershell' | 'gitbash' | 'posix'

export interface RemotePrimitives {
  shellCapabilities?(): Promise<RemoteCapabilities | null>
  exec(
    command: string,
    opts: { cwd?: string; timeoutMs?: number; signal?: AbortSignal; shell?: RemoteShellChoice },
  ): Promise<RemoteExecResult>
  readFile(path: string, opts?: { signal?: AbortSignal }): Promise<string>
  writeFile(
    path: string,
    content: string,
    opts?: { mkdir?: boolean; signal?: AbortSignal },
  ): Promise<{ path?: string; bytes?: number }>
  stat(path: string, opts?: { signal?: AbortSignal }): Promise<RemoteStat>
  listDir(
    path: string,
    opts?: { signal?: AbortSignal },
  ): Promise<{ path: string; entries: RemoteDirEntry[] }>
  startJob(
    command: string,
    opts: { cwd: string; shell?: RemoteShellChoice },
  ): Promise<{ jobId: string; pid?: number }>
  jobOutput(
    jobId: string,
    offsets: { out: number; err: number },
    maxBytes?: number,
  ): Promise<RemoteJobChunk>
  jobKill(jobId: string): Promise<void>
  lineCount?(path: string, opts?: { signal?: AbortSignal }): Promise<RemoteLineCount>
}
