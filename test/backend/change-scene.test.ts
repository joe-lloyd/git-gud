import { type ChangeFacts, type CommitFacts, type Frame, ROW_HEIGHT, type TipFrame, frameAt, replayOf } from '@gitgud/peer-protocol'
import { expect, it } from 'vitest'
import { changeOf, commitOf, factsOf } from '../fixtures/changes'

type Point = readonly [number, number]

const commit = (sha: string): CommitFacts =>
  commitOf({ sha, subject: `the ${sha}`, files: [{ path: `${sha}.ts`, status: 'added', lines: [{ mark: '+', text: sha }] }] })

const [top, middle, bottom, newer, side] = [commit('top'), commit('middle'), commit('bottom'), commit('newer'), commit('side')]
const again = ({ sha, ...rest }: CommitFacts, over: Partial<CommitFacts> = {}): CommitFacts => ({ ...rest, sha: `${sha}-again`, ...over })
const rebased = { summary: changeOf({ kind: 'rebase' }), before: [top, middle, bottom] }
const moved = { ...rebased, after: [again(top), again(middle), again(bottom)], upstream: { name: 'main', commits: [newer] } }
const folded = again(bottom, { files: [...bottom.files, ...middle.files] })

const isNear = ([ax, ay]: Point, [bx, by]: Point): boolean => Math.hypot(ax - bx, ay - by) < 0.5

function endsOf(path: string): Point[] {
  const points = path.slice(1).split('L').map((point): Point => {
    const [x, y] = point.split(' ').map(Number)
    return [x ?? Number.NaN, y ?? Number.NaN]
  })
  return [points[0], points.at(-1)].filter((point) => point !== undefined)
}

function chainFrom(frame: Frame, id: string): string[] {
  const wires = frame.wires.filter(({ opacity }) => opacity > 0).map(({ path }) => endsOf(path))
  let found = frame.nodes.filter((node) => node.id === id).map(({ x, y }): Point => [x, y])
  for (const _ of wires) {
    const touching = wires.filter((ends) => ends.some((end) => found.some((point) => isNear(point, end))))
    found = [...found, ...touching.flat().filter((end) => found.every((point) => !isNear(point, end)))]
  }
  return frame.nodes.filter(({ x, y, opacity }) => opacity > 0 && found.some((point) => isNear(point, [x, y]))).map((node) => node.id)
}

it.each<{ name: string; facts: Partial<ChangeFacts>; from: string; during: string[]; after: string[] }>([
  { name: 'a rebased branch', facts: moved, from: 'middle', during: ['top', 'middle', 'bottom'], after: ['newer', 'top', 'middle', 'bottom', 'b0'] },
  { name: 'a commit that is cut out', facts: { ...rebased, after: [again(top), bottom] }, from: 'middle', during: ['middle'], after: [] },
  { name: 'a commit that lands on the one it is folded into', facts: { ...rebased, after: [again(top), folded] }, from: 'middle', during: ['middle'], after: ['top', 'bottom', 'b0'] },
  { name: 'a commit moved down', facts: { ...rebased, after: [again(middle), again(bottom), again(top)] }, from: 'top', during: ['top'], after: ['top', 'middle', 'bottom', 'b0'] },
  { name: 'a picked copy', facts: { summary: changeOf({ kind: 'pick' }), other: { name: 'other', commits: [side] } }, from: 'c1', during: ['c1'], after: ['b0', 'c1'] },
  { name: 'a merge', facts: { summary: changeOf({ kind: 'merge' }), other: { name: 'other', commits: [side] } }, from: 'c1', during: ['c1'], after: ['b0', 'side', 'c1'] },
])('breaks the chain around $name while it moves, and joins it again', ({ facts, from, during, after }) => {
  const replay = replayOf(factsOf(facts))
  expect(chainFrom(frameAt(replay, { index: 0, progress: 0.4 }), from).toSorted()).toEqual(during.toSorted())
  expect(chainFrom(frameAt(replay, { index: 0, progress: 1 }), from).toSorted()).toEqual(after.toSorted())
})

const placesOf = (frame: Frame): Point[] => frame.nodes.filter(({ isLifted }) => isLifted).map(({ x, y }) => [x, y])

const stepsOf = (points: Point[]): Point[] =>
  points.slice(1).map(([x, y], index) => {
    const [fromX, fromY] = points[index] ?? [x, y]
    return [Math.round(x - fromX), Math.round(y - fromY)]
  })

it('moves a rebased branch as one stiff piece: out, up and back', () => {
  const replay = replayOf(factsOf(moved))
  const pieces = Array.from({ length: 101 }, (_, part) => placesOf(frameAt(replay, { index: 0, progress: part / 100 })))
  const shapes = new Set(pieces.map((piece) => stepsOf(piece).join(' ')))
  expect(shapes).toEqual(new Set([`0,${String(ROW_HEIGHT)} 0,${String(ROW_HEIGHT)}`]))

  const path = pieces.flatMap((piece) => piece.slice(0, 1))
  const directions = new Set(stepsOf(path).map(([x, y]) => `${String(Math.sign(x))} ${String(Math.sign(y))}`))
  expect(directions).toEqual(new Set(['0 0', '1 0', '0 -1', '-1 0']))
  expect(stepsOf([...path.slice(0, 1), ...path.slice(-1)])).toEqual([[0, -ROW_HEIGHT]])
})

const inOrder = (order: string): CommitFacts[] => order.split('').map((name) => commit(name))

it('leaves no old wire behind when many commits change places at once', () => {
  const [before, after] = [inOrder('0123456'), inOrder('6425310')]
  const frame = frameAt(replayOf(factsOf({ ...rebased, before, after })), { index: 0, progress: 1 })
  const lengths = frame.wires.filter(({ opacity }) => opacity > 0).map(({ path }) => stepsOf(endsOf(path)))
  expect(lengths.flat().filter(([x, y]) => Math.hypot(x, y) > ROW_HEIGHT)).toEqual([])
})

it('marks a cut commit in red, strikes it out, and lets it leave', () => {
  const replay = replayOf(factsOf({ ...rebased, after: [again(top), bottom] }))
  const rowAt = (progress: number) => frameAt(replay, { index: 0, progress }).rows.find(({ id }) => id === 'middle')
  expect(rowAt(0)).toMatchObject({ highlight: { tone: 'cut', width: 0 }, strike: 0, opacity: 1 })
  expect(rowAt(0.27)).toMatchObject({ highlight: { tone: 'cut', width: 1, alpha: 1 }, strike: 1, opacity: 1 })
  expect(rowAt(1)).toMatchObject({ opacity: 0 })
})

const isShown = ({ name, size }: TipFrame): boolean => name === 'topic' && size > 0

it('moves the branch name along to the new tip', () => {
  const replay = replayOf(factsOf({ ...rebased, before: [top, bottom], after: [bottom] }))
  const namedAt = (progress: number) => frameAt(replay, { index: 0, progress }).rows.filter(({ tips }) => tips.some((tip) => isShown(tip))).map(({ id }) => id)
  expect(namedAt(0)).toEqual(['top'])
  expect(namedAt(1)).toEqual(['bottom'])
})
