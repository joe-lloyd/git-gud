import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { ChangeLog } from '../../src/renderer/components/Replay/ChangeLog'
import { ReplayDetail } from '../../src/renderer/components/Replay/ReplayDetail'
import { ReplayStage } from '../../src/renderer/components/Replay/ReplayStage'
import { useChanges } from '../../src/renderer/hooks/useChanges'
import { changeOf, factsOf } from '../fixtures/changes'

const Page = ({ revision }: { revision: number }) => {
  const changes = useChanges({ mainPath: '/repo', revision, view: 'free' })
  return (
    <>
      <ReplayStage player={changes.player} />
      <ReplayDetail player={changes.player} />
      <ChangeLog changes={changes} />
    </>
  )
}

const replay = () => screen.queryByRole('region', { name: /^Replay/ })

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  Element.prototype.scrollIntoView = vi.fn<() => void>()
  vi.mocked(gitApi.getChanges).mockResolvedValue([changeOf()])
  vi.mocked(gitApi.getChangeFacts).mockResolvedValue(factsOf())
})

it('opens a change from the log, shows its end, and closes on Escape', async () => {
  render(<Page revision={1} />)
  fireEvent.click(await screen.findByRole('button', { name: /Claude committed “fix: dates”/ }))
  await screen.findByRole('button', { name: 'Changes dates.ts' })

  fireEvent.click(screen.getByRole('button', { name: 'After' }))
  expect(replay()?.textContent).toContain('Commits it with a message')
  expect(screen.getByRole('complementary', { name: 'What changed' }).textContent).toContain('short')

  fireEvent.keyDown(document.body, { key: 'Escape' })
  expect(replay()).toBeNull()
})

it('marks a new change but does not cover the commit form while you type in it', async () => {
  const { rerender } = render(<Page revision={1} />)
  await screen.findByRole('button', { name: 'Play last 1' })
  const [panel, message] = [document.createElement('div'), document.createElement('textarea')]
  panel.className = 'right-panel-body'
  panel.append(message)
  document.body.append(panel)
  message.focus()
  vi.mocked(gitApi.getChanges).mockResolvedValue([changeOf({ id: 'two', at: 200 }), changeOf()])
  rerender(<Page revision={2} />)

  await screen.findByRole('button', { name: 'Play 1 new' })
  expect(gitApi.getChangeFacts).not.toHaveBeenCalled()
  expect(replay()).toBeNull()
})
