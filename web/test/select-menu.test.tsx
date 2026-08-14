import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { SelectMenu } from '../src/components/ui/SelectMenu'

describe('SelectMenu', () => {
  it('展开后渲染自定义菜单并可选择', () => {
    const onChange = vi.fn()
    render(
      <SelectMenu
        aria-label="选择模型"
        value="a"
        onChange={onChange}
        options={[
          { value: 'a', label: 'alpha', group: 'DeepSeek' },
          { value: 'b', label: 'beta', group: 'DeepSeek' },
        ]}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '选择模型' }))
    expect(screen.getByRole('listbox')).toBeTruthy()
    expect(screen.getByText('DeepSeek')).toBeTruthy()
    fireEvent.click(screen.getByRole('option', { name: /beta/i }))
    expect(onChange).toHaveBeenCalledWith('b')
  })
})
