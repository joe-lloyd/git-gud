import type { ChangeFacts, ChangeSummary, CommitFacts } from '@gitgud/peer-protocol'
import { createReplayPlayer, type PlayerEngine, type ReplayPlayer } from '../../src/renderer/lib/replayPlayer'

export const commitOf = (over: Partial<CommitFacts> = {}): CommitFacts => ({
  sha: 'c1',
  parents: ['b0'],
  author: 'Joe',
  authoredAt: 100,
  subject: 'fix: dates',
  body: '',
  files: [{ path: 'src/dates.ts', status: 'changed', lines: [{ mark: '-', text: 'long' }, { mark: '+', text: 'short' }] }],
  ...over,
})

export const changeOf = (over: Partial<ChangeSummary> = {}): ChangeSummary => ({
  id: 'one',
  kind: 'commit',
  branch: 'topic',
  title: 'Committed “fix: dates”',
  actor: 'Claude',
  at: 100,
  before: 'b0',
  after: 'c1',
  action: 'commit: fix: dates',
  onto: '',
  ...over,
})

export const factsOf = (over: Partial<ChangeFacts> = {}): ChangeFacts => ({
  summary: changeOf(),
  before: [],
  after: [commitOf()],
  context: [commitOf({ sha: 'b0', subject: 'first', authoredAt: 1 })],
  upstream: { name: '', commits: [] },
  other: { name: '', commits: [] },
  trunk: { name: 'main', sha: 'b0', fork: 'b0' },
  isCut: false,
  ...over,
})

interface HandDriven {
  player: ReplayPlayer
  desk: { isFree: boolean }
  pass: (milliseconds: number) => void
  rest: () => void
}

const FRAME = 50

export function handDriven(load: PlayerEngine['load']): HandDriven {
  let now = 0
  let frames: ((now: number) => void)[] = []
  let rests: (() => void)[] = []
  const desk = { isFree: true }
  const player = createReplayPlayer({
    load,
    nextFrame: (draw) => { frames.push(draw) },
    later: (run) => { rests.push(run) },
    isFree: () => desk.isFree,
  })
  return {
    player,
    desk,
    pass: (milliseconds) => {
      for (const end = now + milliseconds; now < end; now += FRAME) {
        const due = frames
        frames = []
        for (const draw of due) draw(now)
      }
    },
    rest: () => {
      const due = rests
      rests = []
      for (const run of due) run()
    },
  }
}
