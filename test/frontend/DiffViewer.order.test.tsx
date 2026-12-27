import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { DiffViewer } from '../../src/renderer/components/DiffViewer/DiffViewer'
import { ToastProvider } from '../../src/renderer/components/Toast/Toast'

const diffOf = (text: string) => ({ diff: `--- a/f\n+++ b/f\n@@ -1 +1 @@\n-old\n+${text}\n` })

describe('DiffViewer request order', () => {
  it('ignores a slow answer for a file the user has already left', async () => {
    const answers = new Map<string, (r: { diff: string }) => void>()
    vi.mocked(window.gitApi.getFileDiff).mockImplementation((path: string) => new Promise((res) => { answers.set(path, res) }))
    Object.assign(window.gitApi, { getFileDiffSources: vi.fn().mockResolvedValue(null) })
    const view = (path: string) => <ToastProvider><DiffViewer filePath={path} onClose={() => {}} /></ToastProvider>

    const { rerender } = render(view('slow.txt'))
    rerender(view('fast.txt'))
    await act(async () => { answers.get('fast.txt')!(diffOf('from fast')) })
    await act(async () => { answers.get('slow.txt')!(diffOf('from slow')) })

    expect(screen.getByText('from fast')).toBeInTheDocument()
    expect(screen.queryByText('from slow')).toBeNull()
  })
})
