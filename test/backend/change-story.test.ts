import { type ChangeFacts, type ChangeSummary, changesIn, parseReflog, replayOf } from '@gitgud/peer-protocol'
import { expect, it } from 'vitest'
import { changeOf, commitOf, factsOf } from '../fixtures/changes'

const entry = (...fields: string[]): string => `${fields.join('\u{1F}')}\u{1E}\n`

function moved(action: string, people = 'Joe'): string {
  const older = entry('c1', 'refs/heads/topic@{100 +0100}', 'commit: older', 'older', 'Joe')
  return entry('c2', 'refs/heads/topic@{200 +0100}', action, 'the subject', people) + older
}

it.each<{ action: string; people?: string; told: Pick<ChangeSummary, 'actor' | 'kind' | 'title'> }>([
  { action: 'commit: the subject', people: 'Joe\u{1F}Codex <noreply@openai.com>', told: { kind: 'commit', title: 'Committed “the subject”', actor: 'Codex' } },
  { action: 'commit (amend): the subject', people: 'claude', told: { kind: 'amend', title: 'Amended “the subject”', actor: 'Claude' } },
  { action: 'commit (merge): the subject', told: { kind: 'merge', title: 'Merged another branch into topic', actor: null } },
  { action: 'revert: the subject', told: { kind: 'revert', title: 'Committed “the subject”', actor: null } },
  { action: 'pull: Fast-forward', told: { kind: 'update', title: 'Updated topic', actor: null } },
  { action: 'pull origin main: Merge made by the \'ort\' strategy.', told: { kind: 'merge', title: 'Merged origin main into topic', actor: null } },
  { action: 'pull --rebase origin main (finish): refs/heads/topic onto c0', people: 'Claude', told: { kind: 'rebase', title: 'Rebased topic', actor: null } },
  { action: 'branch: Reset to main', told: { kind: 'reset', title: 'Reset topic', actor: null } },
  { action: 'fetch origin main:topic: storing head', told: { kind: 'update', title: 'Updated topic', actor: null } },
])('reads “$action”', ({ action, people, told }) => {
  const moves = parseReflog(moved(action, people))
  expect(changesIn(moves)).toEqual([expect.objectContaining({ ...told, before: 'c1', after: 'c2', at: 200 })])
})

const file = (path: string) => commitOf({ files: [{ path, status: 'changed', lines: [] }] }).files
const run = (amount: number, name: string) => Array.from({ length: amount }, (_, index) => commitOf({ sha: `${name}${String(index)}`, subject: `${name} ${String(index)}`, authoredAt: index, files: file(`${name}${String(index)}.ts`) }))

it.each<{ name: string; facts: Partial<ChangeFacts>; captions: string[]; first: string[] }>([
  {
    name: 'one file at a time, then the rest together, with lock files last',
    facts: { after: [commitOf({ files: ['pnpm-lock.yaml', 'a.test.ts', 'a.ts', 'b.ts', 'c.md'].flatMap((path) => file(path)) })] },
    captions: ['Changes a.ts', 'Changes b.ts', 'Changes a.test.ts', 'Changes 2 more files', 'Commits it with a message'],
    first: ['first'],
  },
  {
    name: 'a commit without files',
    facts: { after: [commitOf({ files: [] })] },
    captions: ['Commits “fix: dates”'],
    first: ['first'],
  },
  {
    name: 'a long branch in short',
    facts: { summary: changeOf({ kind: 'reset' }), before: run(9, 'old'), after: [] },
    captions: ['Takes 9 commits off topic'],
    first: ['old 0', '7 more commits', 'old 8', 'first'],
  },
  {
    name: 'many cuts as one',
    facts: { summary: changeOf({ kind: 'rebase' }), before: run(6, 'old'), after: run(6, 'old').slice(5) },
    captions: ['Cuts out 5 commits'],
    first: ['old 0', 'old 1', 'old 2', 'old 3', 'old 4', 'old 5', 'first'],
  },
  {
    name: 'a rebase that changed nothing',
    facts: { summary: changeOf({ kind: 'rebase' }), before: run(2, 'old'), after: run(2, 'old') },
    captions: ['Writes 2 commits again without changing anything in them'],
    first: ['old 0', 'old 1', 'first'],
  },
  {
    name: 'more commits than it reads',
    facts: { summary: changeOf({ kind: 'rebase' }), before: run(100, 'old'), after: run(1, 'new'), isCut: true },
    captions: ['Changes more than 100 commits on topic'],
    first: ['old 0', '98 more commits', 'old 99', 'first'],
  },
])('tells $name', ({ facts, captions, first }) => {
  const { start, steps } = replayOf(factsOf(facts))
  expect(steps.map(({ caption }) => caption)).toEqual(captions)
  expect(start.rows.map(({ id }) => start.cards[id]?.subject)).toEqual(first)
})
