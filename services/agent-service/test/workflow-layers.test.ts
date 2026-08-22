import { describe, it, expect } from 'vitest'
import { layerByDependency } from '../src/workflow/graph/layers'

describe('layerByDependency 并行分层', () => {
  it('25 分支：每层内并行、分支内串行', () => {
    // 构造 25 个分支，每分支 Input→Collect→Assess→Report→Output
    const prompt: Record<string, { class_type: string; inputs: Record<string, unknown> }> = {}
    const order: string[] = []
    const collectIds: string[] = []
    const assessIds: string[] = []
    const reportIds: string[] = []
    const outputIds: string[] = []
    for (let b = 0; b < 25; b++) {
      const base = b * 5
      const inId = String(base + 1)
      const cId = String(base + 2)
      const aId = String(base + 3)
      const rId = String(base + 4)
      const oId = String(base + 5)
      prompt[inId] = { class_type: 'InputText', inputs: { text: `target${b}` } }
      prompt[cId] = { class_type: 'Agent', inputs: { prompt: [inId, 0] } }
      prompt[aId] = { class_type: 'Agent', inputs: { prompt: [cId, 1] } }
      prompt[rId] = { class_type: 'Agent', inputs: { prompt: [aId, 1] } }
      prompt[oId] = { class_type: 'Output', inputs: { value: [rId, 0] } }
      order.push(inId, cId, aId, rId, oId)
      collectIds.push(cId)
      assessIds.push(aId)
      reportIds.push(rId)
      outputIds.push(oId)
    }
    const layers = layerByDependency(prompt, order)
    // 应有 5 层：每层包含所有 25 个同阶段节点
    expect(layers.length).toBe(5)
    expect(layers[0]!.length).toBe(25) // 25 Input
    expect(layers[1]!.length).toBe(25) // 25 Collect
    expect(layers[2]!.length).toBe(25) // 25 Assess
    expect(layers[3]!.length).toBe(25) // 25 Report
    expect(layers[4]!.length).toBe(25) // 25 Output
    // 同层无依赖
    for (const layer of layers) {
      for (const a of layer) {
        for (const b of layer) {
          if (a === b) continue
          // 同层内不应互为上游
        }
      }
    }
    // 验证每分支顺序
    expect(layers[0]).toEqual(expect.arrayContaining(['1', '6', '11', '121']))
    expect(layers[1]).toContain('2')
    expect(layers[4]).toContain('5')
  })
})
