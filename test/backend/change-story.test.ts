import { type ChangeFacts, type ChangeSummary, type CommitFacts, type DiffLine, changesIn, parseReflog, replayOf } from '@gitgud/peer-protocol'
import { expect, it } from 'vitest'
import { diffLines, diffWords } from '../../packages/peer-protocol/src/changes/words'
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

const marked = (lines: DiffLine[]): string[] => lines.map(({ mark, text }) => mark + text)

it.each<{ name: string; old: string; now: string; words: string[] }>([
  { name: 'one word', old: 'fix the date column', now: 'fix the tag column', words: [' fix the ', '-date ', '+tag ', ' column '] },
  { name: 'words put in', old: 'fix the date', now: 'fix the long date again', words: [' fix the ', '+long ', ' date ', '+again '] },
  { name: 'words taken out', old: 'really fix the date', now: 'fix date', words: ['-really ', ' fix ', '-the ', ' date '] },
  { name: 'changes that touch each other as one', old: 'a b c d e f', now: 'a x y d e f', words: [' a ', '-b c ', '+x y ', ' d e f '] },
  { name: 'another sentence as a whole', old: 'wip', now: 'fix: show the date', words: ['-wip', '+fix: show the date'] },
])('marks $name in a message', ({ old, now, words }) => {
  expect(marked(diffWords(old, now))).toEqual(words)
})

it('marks the lines of a message body', () => {
  expect(marked(diffLines('one\ntwo\nthree', 'one\n2\nthree'))).toEqual([' one', '-two', '+2', ' three'])
  expect(marked(diffLines('', 'new\nbody'))).toEqual(['+new', '+body'])
})

const work = (sha: string, lines: string[], over: Partial<CommitFacts> = {}): CommitFacts =>
  commitOf({ sha, subject: sha, files: [{ path: 'a.ts', status: 'changed', lines: lines.map((line) => ({ mark: line.startsWith('-') ? '-' : '+', text: line.slice(1) })) }], ...over })

it.each<{ name: string; facts: Partial<ChangeFacts>; details: string[][] }>([
  { name: 'the lines and then the message of a commit', facts: { after: [work('c1', ['-old', '+new'], { body: 'Why.' })] }, details: [['-old', '+new'], ['+Why.', ' new']] },
  { name: 'what a cut takes away', facts: { before: [work('two', ['-old', '+new']), work('one', ['+1'])], after: [work('one', ['+1'])] }, details: [['-new']] },
  { name: 'what a fold brings along', facts: { before: [work('two', ['+2']), work('one', ['+1'])], after: [work('one', ['+1', '+2'])] }, details: [[' 1', '+2']] },
  { name: 'a fold that only takes something back', facts: { before: [work('two', ['-1']), work('one', ['+1', '+2'])], after: [work('one', ['+2'])] }, details: [[' 1', ' 2', '-1']] },
  { name: 'what an edit changed in a commit', facts: { before: [work('one', ['+1', '+2'])], after: [work('one', ['+1', '+3'])] }, details: [['-2', '+3']] },
  { name: 'the old and the new body', facts: { before: [work('one', ['+1'], { body: 'a\nb' })], after: [work('one', ['+1'], { body: 'a\nc' })] }, details: [[' a', '-b', '+c']] },
  { name: 'what a reset takes off', facts: { before: [work('one', ['+1'])], after: [] }, details: [['-1']] },
])('shows $name', ({ facts, details }) => {
  const { steps } = replayOf(factsOf({ summary: changeOf({ kind: 'rebase' }), ...facts }))
  expect(steps.map(({ detail }) => detail.files.flatMap(({ lines }) => marked(lines)))).toEqual(details)
})
