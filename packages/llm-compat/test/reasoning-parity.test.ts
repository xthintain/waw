// llm-compat 的推理强度常量是本地副本（CommonJS 包不取 ESM 包的运行时值），
// 取值必须与 shared-types 的 LLM_REASONING_EFFORTS 逐项一致。
import { describe, expect, it } from 'vitest'
import { LLM_REASONING_EFFORTS as SHARED_EFFORTS } from '@waw/shared-types'
import { LLM_REASONING_EFFORTS as COMPAT_EFFORTS } from '../src/types'

describe('reasoning effort parity', () => {
  it('keeps the same entries in the same order as shared-types', () => {
    expect([...COMPAT_EFFORTS]).toEqual([...SHARED_EFFORTS])
  })
})
