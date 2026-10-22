/** 读 SSE 下一帧；abort 时 cancel reader，避免卡在 read() 上无法中断对话。 */
export async function readStreamChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal.aborted) {
    await reader.cancel().catch(() => undefined)
    return { done: true, value: undefined }
  }
  const onAbort = (): void => {
    void reader.cancel().catch(() => undefined)
  }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    return await reader.read()
  } catch (err) {
    if (signal.aborted) return { done: true, value: undefined }
    throw err
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

export function releaseReader(reader: ReadableStreamDefaultReader<Uint8Array>): void {
  try {
    reader.releaseLock()
  } catch {
    // cancel() 可能已释放
  }
}
