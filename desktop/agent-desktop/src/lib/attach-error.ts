/**
 * What the composer says when one upload is refused.
 *
 * The host answers with a machine code and an English validator message; the
 * transcript is read by the person who just picked a file, so the two cases a
 * person can act on ("this type is not accepted", "this file is too big") get
 * their own sentence. Anything else keeps the host's text rather than a
 * generic "upload failed".
 */
export function attachErrorMessage(
  file: { name: string; size: number },
  failure: { code?: string; message?: string },
): string {
  if (failure.code === 'bad_type') {
    return `「${file.name}」的文件类型不受支持：可上传图片、PDF、文本/代码或 Office 文档`
  }
  if (failure.code === 'too_large') {
    return `「${file.name}」太大，单个文件上限 50 MB`
  }
  return failure.message ?? `「${file.name}」上传失败`
}
