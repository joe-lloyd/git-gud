import { replayOf } from '@gitgud/peer-protocol'
import { expect, it } from 'vitest'
import { readChangeFacts, readChanges } from '../../src/main/change-reader'
import { openWorkshop, type Workshop } from './fixtures/workshop'

function onTopic(): Workshop {
  const shop = openWorkshop()
  shop.commit('first', { 'row.ts': 'a\nb\nc\n' })
  shop.wait()
  shop.run('switch', '-qc', 'topic')
  return shop
}

async function replayCalled(shop: Workshop, title: string) {
  const changes = await readChanges(shop.git, 40)
  const change = changes.find((entry) => entry.title === title)
  const facts = await readChangeFacts(shop.git, change?.id ?? '')
  if (!change || !facts) throw new Error(`No change is called ${title}`)
  const { steps } = replayOf(facts)
  const last = steps.at(-1)
  return { actor: change.actor, steps, last, files: last?.detail.files ?? [] }
}

async function tell(shop: Workshop, title: string) {
  const { actor, steps, last } = await replayCalled(shop, title)
  const branch = last?.view.rows.filter(({ lane }) => lane === 0).map(({ id }) => last.view.cards[id]?.subject)
  return { actor, captions: steps.map(({ caption }) => caption), branch }
}

const three = (shop: Workshop): string[] => ['one', 'two', 'three'].map((name) => shop.commit(name, { [`${name}.ts`]: `${name}\n` }))

interface Scenario {
  name: string
  act: (shop: Workshop) => void
  title: string
  told: { actor: string | null; captions: string[]; branch: string[] }
}

it.each<Scenario>([
  {
    name: 'a commit by an agent, code before tests',
    act: (shop) => { shop.commit('fix: dates\n\nCo-Authored-By: Claude <noreply@anthropic.com>', { 'dates.test.ts': 'expect\n', 'row.ts': 'a\nB\nc\n' }) },
    title: 'Committed “fix: dates”',
    told: { actor: 'Claude', captions: ['Changes row.ts', 'Adds dates.test.ts', 'Commits it with a message'], branch: ['fix: dates'] },
  },
  {
    name: 'a cherry-pick, with the branch it came from',
    act: (shop) => { three(shop); shop.run('switch', '-qc', 'other', 'main'); shop.wait(); shop.run('cherry-pick', 'topic') },
    title: 'Picked “three”',
    told: { actor: null, captions: ['Copies “three” from topic and sticks the copy on other'], branch: ['three'] },
  },
  {
    name: 'a rebase onto a main that moved on',
    act: (shop) => { three(shop); shop.run('switch', '-q', 'main'); shop.commit('newer', { 'newer.ts': 'x\n' }); shop.wait(); shop.run('rebase', '-q', 'main', 'topic') },
    title: 'Rebased topic',
    told: { actor: null, captions: ['Cuts topic off its old place and sticks it on top of main'], branch: ['three', 'two', 'one'] },
  },
  {
    name: 'a rebase of a branch that is gone, onto one that moved on',
    act: (shop) => {
      three(shop)
      shop.run('switch', '-qc', 'lower', 'main')
      shop.commit('low', { 'low.ts': 'x\n' })
      shop.wait()
      shop.run('rebase', '-q', 'lower', 'topic')
      shop.run('switch', '-q', 'lower')
      shop.commit('lower still', { 'low.ts': 'y\n' })
      shop.run('branch', '-qD', 'topic')
    },
    title: 'Rebased topic',
    told: { actor: null, captions: ['Cuts topic off its old place and sticks it on top of lower'], branch: ['three', 'two', 'one'] },
  },
  {
    name: 'a cut, a fold and new words, for commits made in the same second',
    act: (shop) => {
      const [one, two, last] = three(shop)
      const wip = shop.commit('wip', { 'wip.ts': 'x\n' })
      const more = shop.commit('more', { 'more.ts': 'y\n' })
      shop.wait()
      shop.rebaseWith([`pick ${String(one)}`, `pick ${String(two)}`, `squash ${more}`, `pick ${String(last)}`, `drop ${wip}`], 'two and more\n')
    },
    title: 'Rebased topic',
    told: { actor: null, captions: ['Cuts out “wip”', 'Folds “more” into “two”', 'Rewrites the message of “two”'], branch: ['three', 'two and more', 'one'] },
  },
  {
    name: 'a commit moved down the branch',
    act: (shop) => { const [one, two, last] = three(shop); shop.wait(); shop.rebaseWith([last, one, two].map((sha) => `pick ${String(sha)}`)) },
    title: 'Rebased topic',
    told: { actor: null, captions: ['Cuts out “three” and sticks it at the start of the branch'], branch: ['two', 'one', 'three'] },
  },
  {
    name: 'an amend that changes the message and a file',
    act: (shop) => { three(shop); shop.wait(); shop.write('three.ts', 'three\nfour\n'); shop.run('commit', '-qa', '--amend', '-m', 'three and four') },
    title: 'Amended “three and four”',
    told: { actor: null, captions: ['Rewrites the message of “three”', 'Changes what is in “three and four”'], branch: ['three and four', 'two', 'one'] },
  },
  {
    name: 'an amend that only changes the author',
    act: (shop) => { three(shop); shop.wait(); shop.run('commit', '-q', '--amend', '--no-edit', '--author=Alice <alice@example.com>') },
    title: 'Amended “three”',
    told: { actor: null, captions: ['Changes the author of “three” to Alice'], branch: ['three', 'two', 'one'] },
  },
  {
    name: 'an empty branch that follows main',
    act: (shop) => { shop.run('switch', '-q', 'main'); shop.commit('newer', { 'newer.ts': 'x\n' }); shop.wait(); shop.run('rebase', '-q', 'main', 'topic') },
    title: 'Rebased topic',
    told: { actor: null, captions: ['Moves topic up to main'], branch: [] },
  },
  {
    name: 'work on a branch that got another name and is gone',
    act: (shop) => {
      shop.commit('early', { 'early.ts': 'x\n' })
      shop.run('branch', '-m', 'renamed')
      shop.commit('late', { 'late.ts': 'x\n' })
      shop.run('reset', '-q', '--hard', 'HEAD~1')
      shop.run('switch', '-q', 'main')
      shop.run('branch', '-qD', 'renamed')
    },
    title: 'Reset renamed',
    told: { actor: null, captions: ['Takes “late” off renamed'], branch: ['early'] },
  },
  {
    name: 'a message full of separators',
    act: (shop) => { shop.commit('odd \u{1E}--output=x\u{1F}y\n\nbody\u{1E}\u{1D}tail', { 'odd.ts': '\u{1E}\u{1D}\u{1F}\n' }) },
    title: 'Committed “odd \u{1E}--output=x\u{1F}y”',
    told: { actor: null, captions: ['Adds odd.ts', 'Commits it with a message'], branch: ['odd \u{1E}--output=x\u{1F}y'] },
  },
  {
    name: 'a reset',
    act: (shop) => { three(shop); shop.wait(); shop.run('reset', '-q', '--hard', 'HEAD~2') },
    title: 'Reset topic',
    told: { actor: null, captions: ['Takes 2 commits off topic'], branch: ['one'] },
  },
  {
    name: 'a merge',
    act: (shop) => { three(shop); shop.run('switch', '-qc', 'release', 'main'); shop.wait(); shop.run('merge', '-q', '--no-ff', '-m', 'merge topic', 'topic') },
    title: 'Merged topic into release',
    told: { actor: null, captions: ['Merges topic into release'], branch: ['merge topic'] },
  },
  {
    name: 'a fast-forward',
    act: (shop) => { three(shop); shop.run('switch', '-qc', 'release', 'main'); shop.wait(); shop.run('merge', '-q', 'topic') },
    title: 'Updated release',
    told: { actor: null, captions: ['Brings in 3 commits'], branch: ['three', 'two', 'one'] },
  },
  {
    name: 'a new branch',
    act: (shop) => { three(shop) },
    title: 'Started topic',
    told: { actor: null, captions: ['Starts topic at “first”'], branch: [] },
  },
  {
    name: 'work in another worktree on a branch that is gone',
    act: (shop) => {
      const side = shop.side('agent')
      side.wait()
      side.commit('from the side', { 'side.ts': 'x\n' })
      side.run('switch', '-q', '--detach')
      shop.run('branch', '-qD', 'agent')
    },
    title: 'Committed “from the side”',
    told: { actor: null, captions: ['Adds side.ts', 'Commits it with a message'], branch: ['from the side'] },
  },
])('tells $name', async ({ act, title, told }) => {
  const shop = onTopic()
  act(shop)
  expect(await tell(shop, title)).toEqual(told)
})

it('does not call the commits of a rebased lower branch cut out', async () => {
  const shop = onTopic()
  three(shop)
  shop.run('switch', '-qc', 'upper')
  shop.commit('on top', { 'top.ts': 'x\n' })
  shop.run('switch', '-q', 'main')
  shop.commit('newer', { 'newer.ts': 'x\n' })
  shop.wait()
  shop.run('rebase', '-q', 'main', 'topic')
  shop.wait()
  shop.run('rebase', '-q', 'topic', 'upper')

  expect(await tell(shop, 'Rebased upper')).toEqual({ actor: null, captions: ['Cuts upper off its old place and sticks it on top of topic'], branch: ['on top'] })
})

it('shows how a conflict was resolved, not what the other branch had', async () => {
  const shop = onTopic()
  shop.commit('one', { 'row.ts': 'a\n1\nc\n' })
  shop.run('switch', '-q', 'main')
  shop.commit('two', { 'row.ts': 'a\n2\nc\n' })
  shop.wait()
  shop.run('merge', '-q', '--no-commit', '-s', 'ours', 'topic')
  shop.commit("Merge branch 'topic'", { 'row.ts': 'a\n3\nc\n' })

  const { last, files } = await replayCalled(shop, 'Merged topic into main')
  expect(last?.caption).toBe('Merges topic into main')
  expect(files.flatMap(({ lines }) => lines).map(({ mark, text }) => mark + text)).toEqual([' a', '-2', '+3', ' c'])
})

it('lists what happened newest first, also within one second', async () => {
  const shop = onTopic()
  const [one, two, last] = three(shop)
  shop.rebaseWith([one, last, two].map((sha) => `pick ${String(sha)}`))

  const changes = await readChanges(shop.git, 5)
  expect(changes.map(({ title }) => title)).toEqual(['Rebased topic', 'Committed “three”', 'Committed “two”', 'Committed “one”', 'Started topic'])
})

it('keeps the order of quick resets, on each branch', async () => {
  const shop = onTopic()
  const [one, two, last] = three(shop)
  shop.run('branch', 'other')
  shop.wait()
  for (const sha of [one, two, one]) shop.run('reset', '-q', '--hard', String(sha))
  shop.run('switch', '-q', 'other')
  shop.run('reset', '-q', '--hard', String(one))

  const changes = await readChanges(shop.git, 4)
  expect(changes.map(({ branch, before, after }) => [branch, before, after])).toEqual([['other', last, one], ['topic', two, one], ['topic', one, two], ['topic', last, one]])
})

const failingOn = (word: string, { git }: Workshop) => (args: string[]): Promise<string> =>
  args.includes(word) ? Promise.reject(new Error('no answer')) : git(args)

it('tells nothing rather than half a story when git fails', async () => {
  const shop = onTopic()
  three(shop)
  const [change] = await readChanges(shop.git, 1)
  await expect(readChangeFacts(failingOn('-p', shop), String(change?.id))).rejects.toThrow('no answer')
  await expect(readChanges(failingOn('-g', shop), 1)).rejects.toThrow('no answer')
})

it('knows nothing about a change that is not in the log', async () => {
  const { git } = onTopic()
  expect(await readChangeFacts(git, 'topic@1:a..b')).toBeNull()
})
