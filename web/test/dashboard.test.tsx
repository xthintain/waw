import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { DashboardPage } from '../src/pages/DashboardPage'

describe('DashboardPage', () => {
  it('renders the heading', () => {
    render(<DashboardPage />)
    expect(screen.getByText('仪表盘')).toBeTruthy()
  })
})
