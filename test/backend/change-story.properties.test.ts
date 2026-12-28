import { type CommitFacts, type RowFrame, frameAt, momentAt, replayOf, totalLength } from '@gitgud/peer-protocol'
import { array, assert, constantFrom, double, integer, property, record, shuffledSubarray, tuple } from 'fast-check'
import { expect, it } from 'vitest'
import { diffWords } from '../../packages/peer-protocol/src/changes/words'
import { changeOf, commitOf, factsOf } from '../fixtures/changes'

const oldCommits = (amount: number): CommitFacts[] =>
  Array.from({ length: amount }, (_, index) =>
    commitOf({ sha: `old-${String(index)}`, subject: `commit ${String(index)}`, files: [{ path: `${String(index)}.ts`, status: 'added', lines: [{ mark: '+', text: String(index) }] }] }))

const extra = ['x', 'y', 'z', 'q', 'r'].map((name) => commitOf({ sha: `extra-${name}`, subject: name, authoredAt: 7, files: [{ path: `${name}.ts`, status: 'added', lines: [] }] }))

const rewrite = integer({ min: 1, max: 5 }).chain((amount) =>
  record({
    kept: shuffledSubarray(oldCommits(amount), { minLength: 1 }),
    words: array(constantFrom('', ' again'), { minLength: 5, maxLength: 5 }),
    newer: constantFrom(0, 1),
    added: integer({ min: 0, max: 5 }),
  }).map(({ kept, words, newer, added }) => {
    const rewritten = kept.map((commit, index) => ({ ...commit, sha: commit.sha.replace('old', 'new'), subject: `${commit.subject}${words[index] ?? ''}` }))
    const after = rewritten.toSpliced(Math.min(added, kept.length), 0, ...extra.slice(0, added))
    return factsOf({ summary: changeOf({ kind: 'rebase' }), before: oldCommits(amount), after, upstream: { name: 'main', commits: Array.from({ length: newer }, () => commitOf({ sha: 'newer', subject: 'newer', authoredAt: 5 })) } })
  }),
)

it('ends every rewrite with exactly the commits the branch has now', async () => {
  await assert(property(rewrite, (facts) => {
    const last = replayOf(facts).steps.at(-1)?.view
    const branch = last?.rows.filter(({ lane }) => lane === 0).map(({ id }) => last.cards[id])
    expect(branch).toEqual(facts.after.map(({ sha, subject, author }) => ({ sha: sha.slice(0, 7), subject, author })))
  }))
})

const isDrawable = ({ top, shift, opacity }: RowFrame): boolean => Number.isFinite(top + shift) && opacity >= 0 && opacity <= 1

it('can draw every moment of every rewrite, and ends with everything in place', async () => {
  await assert(property(rewrite, double({ min: 0, max: 1, noNaN: true }), (facts, part) => {
    const replay = replayOf(facts)
    const at = (elapsed: number) => frameAt(replay, momentAt(replay.steps, elapsed))
    expect(at(totalLength(replay.steps) * part).rows.filter((row) => !isDrawable(row))).toEqual([])

    const end = at(totalLength(replay.steps))
    const resting = end.rows.filter(({ opacity }) => opacity > 0).toSorted((a, b) => a.top - b.top)
    expect(resting.map(({ id, shift }) => [id, shift])).toEqual(replay.steps.at(-1)?.view.rows.map(({ id }) => [id, 0]))
    expect(end.cuts.filter(({ opacity }) => opacity > 0)).toEqual([])
  }))
})

it('keeps both messages readable in the marked words', async () => {
  const message = array(constantFrom('fix', 'the', 'date', 'tag', 'row'), { minLength: 1, maxLength: 8 }).map((words) => words.join(' '))
  await assert(property(tuple(message, message), ([old, now]) => {
    const words = diffWords(old, now)
    const without = (mark: string): string => words.filter((word) => word.mark !== mark).map(({ text }) => text.trim()).join(' ')
    expect([without('+'), without('-')]).toEqual([old, now])
  }))
})
