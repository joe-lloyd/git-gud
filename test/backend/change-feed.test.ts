import { type ChangeSummary, replayOf, totalLength } from '@gitgud/peer-protocol'
import { expect, it } from 'vitest'
import { createChangeFeed } from '../../src/renderer/lib/changeFeed'
import { changeOf, factsOf, handDriven } from '../fixtures/changes'

const LENGTH = totalLength(replayOf(factsOf()).steps)
const change = (id: string, over: Partial<ChangeSummary> = {}): ChangeSummary => changeOf({ id, ...over })

function openFeed() {
  const driven = handDriven(() => Promise.resolve(factsOf()))
  const git = { log: [change('old')], isBroken: false }
  const notes = new Map<string, string>()
  const memory = { recall: (repo: string) => notes.get(repo) ?? null, remember: (repo: string, note: string) => { notes.set(repo, note) } }
  const feed = createChangeFeed({ read: () => Promise.resolve(git.isBroken ? null : git.log), isFree: () => driven.desk.isFree, player: driven.player, memory, isWatching: true })
  return { feed, git, ...driven }
}

it('plays what is new and counts it as seen once it has played', async () => {
  const { feed, player, pass, git } = openFeed()
  await feed.refresh('repo')
  expect([feed.state().unseen, player.state().change]).toEqual([[], null])

  git.log = [change('new', { at: 200 }), ...git.log]
  await feed.refresh('repo')
  await expect.poll(() => player.state().change?.id).toBe('new')
  expect(feed.state().unseen).toEqual(['new'])
  pass(LENGTH + 200)
  expect(feed.state().unseen).toEqual([])
})

it.each<{ name: string; isFree: boolean; isWatching: boolean; args: string[]; over: Partial<ChangeSummary>; unseen: string[] }>([
  { name: 'while you are busy', isFree: false, isWatching: true, args: [], over: {}, unseen: ['new'] },
  { name: 'when you do not watch', isFree: true, isWatching: false, args: [], over: {}, unseen: ['new'] },
  { name: 'for a branch that only started', isFree: true, isWatching: true, args: [], over: { kind: 'start' }, unseen: ['new'] },
  { name: 'for what you did in the app yourself', isFree: true, isWatching: true, args: ['-c', 'x=y', 'commit', '-m', '--'], over: { at: 500 }, unseen: [] },
  { name: 'for a branch you updated from its remote', isFree: true, isWatching: true, args: ['fetch', 'origin', 'topic:topic'], over: { at: 500, kind: 'update' }, unseen: [] },
])('does not start a replay $name', async ({ isFree, isWatching, args, over, unseen }) => {
  const { feed, git, player, desk } = openFeed()
  feed.watch(isWatching)
  desk.isFree = isFree
  await feed.refresh('repo')
  feed.noteOwnCommand({ args, ts: 499_000, durationMs: 1400 })
  git.log = [change('new', { at: 200, ...over }), ...git.log]
  await feed.refresh('repo')

  expect(feed.state().unseen).toEqual(unseen)
  expect(player.state().change).toBeNull()
})

it.each([[['add', '-A']], [['reset', 'HEAD', '--', 'a.ts']], [['fetch', 'origin']]])('still plays a commit by an agent while you run git %j', async (args) => {
  const { feed, git, player } = openFeed()
  await feed.refresh('repo')
  feed.noteOwnCommand({ args, ts: 199_000, durationMs: 1400 })
  git.log = [change('agent', { at: 200 }), ...git.log]
  await feed.refresh('repo')
  await expect.poll(() => player.state().change?.id).toBe('agent')
})

it('keeps the log and replays nothing when git cannot be read for a moment', async () => {
  const { feed, git, player } = openFeed()
  await feed.refresh('repo')
  git.isBroken = true
  await feed.refresh('repo')
  expect(feed.state().changes.map(({ id }) => id)).toEqual(['old'])
  git.isBroken = false
  await feed.refresh('repo')
  expect([feed.state().unseen, player.state().change]).toEqual([[], null])

  git.isBroken = true
  await feed.refresh('other')
  expect(feed.state()).toMatchObject({ repo: null, changes: [] })
})

it('stops the replay of a repository as soon as you go to another one', async () => {
  const { feed, git, player } = openFeed()
  await feed.refresh('repo')
  feed.play(git.log)
  await expect.poll(() => player.state().change?.id).toBe('old')
  const going = feed.refresh('other')
  expect([player.state().change, feed.state().changes]).toEqual([null, []])
  await going
})

it('keeps the dot of what it did not get to when you close early', async () => {
  const { feed, git, player } = openFeed()
  await feed.refresh('repo')
  feed.watch(false)
  git.log = [change('second', { at: 300 }), change('first', { at: 200 }), ...git.log]
  await feed.refresh('repo')
  feed.play(git.log.slice(0, 2).toReversed())
  await expect.poll(() => player.state().change?.id).toBe('first')
  player.close()
  expect(feed.state().unseen).toEqual(['second'])
})

it('stops a live replay when you turn watching off', async () => {
  const { feed, git, player } = openFeed()
  await feed.refresh('repo')
  git.log = [change('new', { at: 200 }), ...git.log]
  await feed.refresh('repo')
  await expect.poll(() => player.state().change?.id).toBe('new')
  feed.watch(false)
  expect(player.state().change).toBeNull()
})

it('plays what an agent does soon after you did something yourself', async () => {
  const { feed, git, player } = openFeed()
  await feed.refresh('repo')
  feed.noteOwnCommand({ args: ['commit', '-m', 'own'], ts: 199_000, durationMs: 1000 })
  git.log = [change('agent', { at: 210 }), change('own', { at: 200 }), ...git.log]
  await feed.refresh('repo')
  await expect.poll(() => player.state().change?.id).toBe('agent')
  expect([feed.state().unseen, player.state().queue]).toEqual([['agent'], []])
})

it('leaves the replay you opened alone when something new happens', async () => {
  const { feed, player, git } = openFeed()
  await feed.refresh('repo')
  feed.play(git.log)
  await expect.poll(() => player.state().change?.id).toBe('old')
  git.log = [change('new', { at: 200 }), ...git.log]
  await feed.refresh('repo')
  expect([player.state().change?.id, feed.state().unseen]).toEqual(['old', ['new']])
})

it('marks what happened in a repository while you looked at another one, also in the same second', async () => {
  const { feed, git, desk } = openFeed()
  desk.isFree = false
  await feed.refresh('repo')
  git.log = [change('second', { at: 200 }), ...git.log]
  await feed.refresh('repo')
  await feed.refresh('other')
  git.log = [change('fourth', { at: 300 }), change('third', { at: 200 }), ...git.log]
  await feed.refresh('repo')
  expect(feed.state().unseen).toEqual(['fourth', 'third', 'second'])
})

const named = (branch: string): ChangeSummary[] => [change(`${branch}@200:b..c`, { at: 200 }), change(`${branch}@100:a..b`)]

it('keeps what you have seen and not seen when a branch gets another name', async () => {
  const { feed, git, desk } = openFeed()
  desk.isFree = false
  git.log = named('topic').slice(1)
  await feed.refresh('repo')
  git.log = named('topic')
  await feed.refresh('repo')
  git.log = named('renamed')
  await feed.refresh('repo')
  expect(feed.state().unseen).toEqual(['renamed@200:b..c'])
  await feed.refresh('other')
  git.log = named('again')
  await feed.refresh('repo')
  expect(feed.state().unseen).toEqual(['again@200:b..c'])
})

it('shows the newest answer when an older one comes in late', async () => {
  const { feed } = openFeed()
  const slow = feed.refresh('repo')
  await feed.refresh(null)
  await slow
  expect(feed.state()).toMatchObject({ repo: null, changes: [] })
})
