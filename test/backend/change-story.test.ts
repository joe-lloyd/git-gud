import { type ChangeFacts, type ChangeSummary, type CommitFacts, type DiffLine, changesIn, parseReflog, replayOf } from '@gitgud/peer-protocol'
import { expect, it } from 'vitest'
import { diffLines, diffWords } from '../../packages/peer-protocol/src/changes/words'
import { changeOf, commitOf, factsOf } from '../fixtures/changes'

const [NEWER, OLDER] = ['c2'.repeat(20), 'c1'.repeat(20)]
const entry = (...fields: string[]): string => `\0${fields.join('\0')}\0\n`

const withTrailer = (people: string): string[] => [...people.split('\0'), ''].slice(0, 2)

function moved(action: string, people = 'Joe'): string {
  const older = entry(OLDER, 'refs/heads/topic@{100 +0100}', 'commit: older', 'older', 'Joe', '')
  return entry(NEWER, 'refs/heads/topic@{200 +0100}', action, 'the subject', ...withTrailer(people)) + older
}

it.each<{ action: string; people?: string; told: Pick<ChangeSummary, 'actor' | 'kind' | 'title'> }>([
  { action: 'commit: the subject', people: 'Joe\0Codex <noreply@openai.com>', told: { kind: 'commit', title: 'Committed “the subject”', actor: 'Codex' } },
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
  expect(changesIn(moves)).toEqual([expect.objectContaining({ ...told, before: OLDER, after: NEWER, at: 200 })])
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
    captions: ['Writes 2 commits again'],
    first: ['old 0', 'old 1', 'first'],
  },
  {
    name: 'more commits than it reads',
    facts: { summary: changeOf({ kind: 'rebase' }), before: run(100, 'old'), after: run(1, 'new'), isCut: true },
    captions: ['Changes more than 100 commits on topic'],
    first: ['old 0', 'many more commits', 'first'],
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
  { name: 'a line that is there twice now, and an empty one', facts: { before: [work('one', ['+1'])], after: [work('one', ['+1', '+1', '+'])] }, details: [['+1', '+']] },
  { name: 'lines that changed places', facts: { before: [work('one', ['+1', '+2'])], after: [work('one', ['+2', '+1'])] }, details: [['-1', '+1']] },
  { name: 'a fold that brings a line the commit already has', facts: { before: [work('two', ['+1']), work('one', ['+1'])], after: [work('one', ['+1', '+1'])] }, details: [[' 1', '+1']] },
  { name: 'the old and the new body', facts: { before: [work('one', ['+1'], { body: 'a\nb' })], after: [work('one', ['+1'], { body: 'a\nc' })] }, details: [[' a', '-b', '+c']] },
  { name: 'what a reset takes off', facts: { before: [work('one', ['+1'])], after: [] }, details: [['-1']] },
])('shows $name', ({ facts, details }) => {
  const { steps } = replayOf(factsOf({ summary: changeOf({ kind: 'rebase' }), ...facts }))
  expect(steps.map(({ detail }) => detail.files.flatMap(({ lines }) => marked(lines)))).toEqual(details)
})

const letters = (names: string): CommitFacts[] => names.split('').map((name) => work(name, [`+${name}`], { files: [{ path: `${name}.ts`, status: 'added', lines: [{ mark: '+', text: name }] }] }))
const newer = { name: 'main', commits: [work('newer', ['+n'], { authoredAt: 5 })] }

it.each<{ name: string; facts: Partial<ChangeFacts>; captions: string[]; rows: string[]; tip: string }>([
  { name: 'a commit put in the middle of a long branch', facts: { before: letters('abcdefg'), after: letters('abcxdefg') }, captions: ['Adds “x”'], rows: ['a', 'b', 'c', 'x', 'd', 'e', 'f', 'g', 'first'], tip: 'a' },
  { name: 'an empty branch that follows main', facts: { after: [], upstream: newer }, captions: ['Moves topic up to main'], rows: ['newer', 'first'], tip: 'newer' },
  { name: 'a branch whose commits are all in main already', facts: { before: newer.commits, after: [], upstream: newer }, captions: ['Moves topic up to main'], rows: ['newer', 'first'], tip: 'newer' },
  { name: 'a branch that lost its only commit on the way', facts: { before: letters('a'), after: [], upstream: newer }, captions: ['Cuts topic off its old place and sticks it on top of main', 'Cuts out “a”'], rows: ['newer', 'first'], tip: 'newer' },
  {
    name: 'which of two commits with the same words and time is gone',
    facts: { before: [work('b', ['+b'], { subject: 'wip', files: file('b.ts') }), work('a', ['+a'], { subject: 'wip', files: file('a.ts') })], after: [work('b2', ['+b'], { subject: 'wip', files: file('b.ts') })] },
    captions: ['Cuts out “wip”'],
    rows: ['wip', 'first'],
    tip: 'b',
  },
  { name: 'where a very long change ends', facts: { before: letters('a'), after: run(100, 'new'), isCut: true }, captions: ['Changes more than 100 commits on topic'], rows: ['new 0', 'many more commits', 'first'], tip: 'new0' },
])('ends right for $name', ({ facts, captions, rows, tip }) => {
  const { steps } = replayOf(factsOf({ summary: changeOf({ kind: 'rebase' }), ...facts }))
  const last = steps.at(-1)?.view
  expect(steps.map(({ caption }) => caption)).toEqual(captions)
  expect(last?.rows.map(({ id }) => last.cards[id]?.subject)).toEqual(rows)
  expect(last?.tips.find(({ name }) => name === 'topic')?.on).toBe(tip)
})
