/**
 * Read the files a native picker handed to an `<input type="file">`, then reset
 * the input so picking the same file again still fires `change`.
 *
 * The order matters: `input.files` is a LIVE list. Clearing `value` first (the
 * obvious way to make the next pick fire) empties that same list, so a handler
 * that checks its length afterwards sees zero files and uploads nothing. Copy
 * before clearing — that silent no-op was the add-attachment bug.
 */
export function takePickedFiles(input: { files: FileList | null; value: string }): File[] {
  const files = Array.from(input.files ?? [])
  input.value = ''
  return files
}
