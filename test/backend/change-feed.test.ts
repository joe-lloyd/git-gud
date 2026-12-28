import { type ChangeSummary, replayOf, totalLength } from '@gitgud/peer-protocol'
import { expect, it } from 'vitest'
import { createChangeFeed } from '../../src/renderer/lib/changeFeed'
import { changeOf, factsOf, handDriven } from '../fixtures/changes'

const LENGTH = totalLength(replayOf(factsOf()).steps)
const change = (id: string, over: Partial<ChangeSummary> = {}): ChangeSummary => changeOf({ id, ...over })

function openFeed() {
  const driven = handDriven(() => Promise.resolve(factsOf()))
  const git = { log: [change('old')] }
  const notes = new Map<string, string>()
  const memory = { recall: (repo: string) => notes.get(repo) ?? null, remember: (repo: string, note: string) => { notes.set(repo, note) } }
  const feed = createChangeFeed({ read: () => Promise.resolve(git.log), player: driven.player, memory, isWatching: true })
  return { feed, git, ...driven }
}

it('plays what is new and counts it as seen once it has played', async () => {
  const { feed, player, pass, git } = openFeed()
  await feed.refresh('repo', 'free')
  expect([feed.state().unseen, player.state().change]).toEqual([[], null])

  git.log = [change('new', { at: 200 }), ...git.log]
  await feed.refresh('repo', 'free')
  await expect.poll(() => player.state().change?.id).toBe('new')
  expect(feed.state().unseen).toEqual(['new'])
  pass(LENGTH + 200)
  expect(feed.state().unseen).toEqual([])
})

it.each<{ name: string; view: 'busy' | 'free'; isWatching: boolean; over: Partial<ChangeSummary>; unseen: string[] }>([
  { name: 'while you are busy', view: 'busy', isWatching: true, over: {}, unseen: ['new'] },
  { name: 'when you do not watch', view: 'free', isWatching: false, over: {}, unseen: ['new'] },
  { name: 'for a branch that only started', view: 'free', isWatching: true, over: { kind: 'start' }, unseen: ['new'] },
  { name: 'for what you did in the app yourself', view: 'free', isWatching: true, over: { at: 500 }, unseen: [] },
])('does not start a replay $name', async ({ view, isWatching, over, unseen }) => {
  const { feed, player, git } = openFeed()
  feed.watch(isWatching)
  await feed.refresh('repo', 'free')
  feed.noteOwnWrite(499_000, 500_400)
  git.log = [change('new', { at: 200, ...over }), ...git.log]
  await feed.refresh('repo', view)

  expect(feed.state().unseen).toEqual(unseen)
  expect(player.state().change).toBeNull()
})

it('plays what an agent does soon after you did something yourself', async () => {
  const { feed, git, player } = openFeed()
  await feed.refresh('repo', 'free')
  feed.noteOwnWrite(199_000, 200_000)
  git.log = [change('agent', { at: 210 }), change('own', { at: 200 }), ...git.log]
  await feed.refresh('repo', 'free')
  await expect.poll(() => player.state().change?.id).toBe('agent')
  expect([feed.state().unseen, player.state().queue]).toEqual([['agent'], []])
})

it('leaves the replay you opened alone when something new happens', async () => {
  const { feed, player, git } = openFeed()
  await feed.refresh('repo', 'free')
  feed.play(git.log)
  await expect.poll(() => player.state().change?.id).toBe('old')
  git.log = [change('new', { at: 200 }), ...git.log]
  await feed.refresh('repo', 'free')
  expect([player.state().change?.id, feed.state().unseen]).toEqual(['old', ['new']])
})

it('marks what happened in a repository while you looked at another one', async () => {
  const { feed, git } = openFeed()
  await feed.refresh('repo', 'free')
  git.log = [change('second', { at: 200 }), ...git.log]
  await feed.refresh('repo', 'busy')
  await feed.refresh('other', 'free')
  git.log = [change('third', { at: 300 }), ...git.log]
  await feed.refresh('repo', 'free')
  expect(feed.state().unseen).toEqual(['third', 'second'])
})

it('shows the newest answer when an older one comes in late', async () => {
  const { feed } = openFeed()
  const slow = feed.refresh('repo', 'free')
  await feed.refresh(null, 'free')
  await slow
  expect(feed.state()).toMatchObject({ repo: null, changes: [] })
})
