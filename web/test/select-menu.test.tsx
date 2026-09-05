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

  it('portal 菜单带 Gemini token 类', () => {
    render(
      <SelectMenu
        aria-label="选择模型"
        portal
        placement="top"
        value="a"
        onChange={() => undefined}
        options={[{ value: 'a', label: 'alpha' }]}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '选择模型' }))
    const menu = screen.getByRole('listbox')
    expect(menu.className).toContain('gemini-theme')
    expect(menu.className).toContain('ui-select-menu')
  })
})
