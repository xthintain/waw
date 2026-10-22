import { describe, expect, it } from 'vitest'
import { parseModelsListBody } from './probe'

describe('parseModelsListBody', () => {
  it('reads OpenAI data[].id', () => {
    expect(
      parseModelsListBody({
        data: [{ id: 'gpt-4o-mini', owned_by: 'openai' }, { id: '  ' }, { id: 'gpt-4o-mini' }],
      }),
    ).toEqual([{ id: 'gpt-4o-mini', ownedBy: 'openai' }])
  })

  it('reads cc-switch models[].id when data is absent', () => {
    expect(
      parseModelsListBody({
        models: [{ id: 'ccs-claude-xai--grok-4.7', ownedBy: 'xai' }, { name: 'fallback-name' }],
      }),
    ).toEqual([{ id: 'ccs-claude-xai--grok-4.7', ownedBy: 'xai' }, { id: 'fallback-name' }])
  })

  it('treats an empty models array as no rows', () => {
    expect(parseModelsListBody({ models: [] })).toEqual([])
  })
})
