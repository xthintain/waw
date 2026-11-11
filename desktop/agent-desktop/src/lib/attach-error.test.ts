import { describe, expect, it } from 'vitest'
import { attachErrorMessage } from './attach-error'

const file = { name: 'pipeline.ts', size: 120 }
const other = { name: 'scan.bin', size: 4096 }

describe('attachErrorMessage', () => {
  it('names the file and the accepted kinds when the type is refused', () => {
    const message = attachErrorMessage(file, { code: 'bad_type' })
    expect(message).toContain('pipeline.ts')
    expect(message).toContain('文本/代码')
    expect(message).not.toContain('unsupported file type')
  })

  it('states the size limit in the person’s units', () => {
    expect(attachErrorMessage(other, { code: 'too_large' })).toContain('50 MB')
  })

  it('falls back to the host text, then to a generic sentence', () => {
    expect(attachErrorMessage(file, { code: 'other', message: 'disk full' })).toBe('disk full')
    expect(attachErrorMessage(file, {})).toBe('「pipeline.ts」上传失败')
  })
})
