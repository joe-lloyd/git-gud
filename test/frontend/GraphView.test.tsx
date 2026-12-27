import React from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { GraphView } from '../../src/renderer/components/Graph/GraphView'

const NOW = new Date('2026-01-01T12:00:00Z')

const commits = Array.from({ length: 200 }, (_, i) => ({
  sha: String(i).padStart(40, '0'), shortSha: String(i).padStart(7, '0'), message: `commit ${i}`,
  author: 'T', email: 't@t.t', date: new Date(NOW.getTime() - (i + 1) * 60_000).toISOString(), timestamp: 0,
  parents: i < 199 ? [String(i + 1).padStart(40, '0')] : [], refs: [],
}))

describe('GraphView', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    HTMLCanvasElement.prototype.getContext = (() => null) as never
    vi.useFakeTimers({ now: NOW })
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('keeps relative dates current while nothing else changes', () => {
    render(<GraphView commits={commits.slice(0, 1)} selectedSha={null} onSelectCommit={() => {}} />)
    expect(screen.getByText('1m ago')).toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(120_000) })
    expect(screen.getByText('3m ago')).toBeInTheDocument()
  })

  it('renders the rows that scroll into view and drops the ones far above', () => {
    const { container } = render(<GraphView commits={commits} selectedSha={null} onSelectCommit={() => {}} />)
    expect(screen.getByText('commit 0')).toBeInTheDocument()
    expect(screen.queryByText('commit 100')).toBeNull()

    const scroller = container.querySelector('.graph-scroll')!
    scroller.scrollTop = 100 * 36 + 17
    fireEvent.scroll(scroller)
    expect(screen.getByText('commit 100')).toBeInTheDocument()
    expect(screen.queryByText('commit 0')).toBeNull()
  })
})
