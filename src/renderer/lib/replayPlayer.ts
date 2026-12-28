import { momentAt, replayOf, startOf, totalLength, type ChangeFacts, type ChangeSummary, type Replay } from '@gitgud/peer-protocol'
import { createStore, type Store } from './store'

type PlayMode = 'live' | 'review'

export interface PlayerState {
  change: ChangeSummary | null
  replay: Replay | null
  elapsed: number
  isPlaying: boolean
  mode: PlayMode
  queue: ChangeSummary[]
}

export interface PlayerEngine {
  load: (id: string) => Promise<ChangeFacts | null>
  nextFrame: (draw: (now: number) => void) => void
  later: (run: () => void, delay: number) => void
  isFree: () => boolean
}

export interface ReplayPlayer extends Pick<Store<PlayerState>, 'state' | 'subscribe'> {
  open: (changes: ChangeSummary[], mode: PlayMode) => Promise<void>
  close: () => void
  toggle: () => void
  seek: (elapsed: number) => void
  goToStep: (index: number) => void
  skip: (direction: -1 | 1) => void
}

const LONGEST_FRAME = 60
const REST_AFTER_LIVE = 1200
const RESTART_WITHIN = 500
const IDLE: PlayerState = { change: null, replay: null, elapsed: 0, isPlaying: false, mode: 'review', queue: [] }

type Transport = Pick<ReplayPlayer, 'goToStep' | 'skip' | 'toggle'>

const transportOf = ({ state, update }: Pick<Store<PlayerState>, 'state' | 'update'>, play: () => void): Transport => ({
  toggle: () => {
    const { replay, elapsed, isPlaying } = state()
    if (!replay) return
    if (isPlaying) {
      update({ isPlaying: false, mode: 'review' })
      return
    }
    if (elapsed >= totalLength(replay.steps)) update({ elapsed: 0 })
    play()
  },
  goToStep: (index) => {
    const { replay } = state()
    if (!replay) return
    update({ elapsed: startOf(replay.steps, index) })
    play()
  },
  skip: (direction) => {
    const { replay, elapsed } = state()
    if (!replay) return
    const { index } = momentAt(replay.steps, elapsed)
    const isEarly = elapsed - startOf(replay.steps, index) < RESTART_WITHIN
    const target = direction === 1 ? index + 1 : index - Number(isEarly)
    update({ elapsed: startOf(replay.steps, Math.max(0, target)) })
  },
})

export function createReplayPlayer({ load, nextFrame, later, isFree }: PlayerEngine): ReplayPlayer {
  const { state, subscribe, update } = createStore(IDLE)
  let session = 0

  const close = () => {
    session += 1
    update(IDLE)
  }

  const run = (own: number, last: number) => {
    nextFrame((now) => {
      const { replay, elapsed, isPlaying } = state()
      if (own !== session || !replay || !isPlaying) return
      const end = totalLength(replay.steps)
      const next = Math.min(end, elapsed + Math.min(LONGEST_FRAME, Math.max(0, now - last)))
      update({ elapsed: next, isPlaying: next < end })
      if (next < end) run(own, now)
      else finish(own)
    })
  }

  const finish = (own: number) => {
    const { queue, mode } = state()
    if (queue.length > 0) void open(queue, mode)
    else if (mode === 'live') later(() => { if (own === session && !state().isPlaying) close() }, REST_AFTER_LIVE)
  }

  const play = () => {
    session += 1
    const own = session
    update({ isPlaying: true })
    nextFrame((now) => { run(own, now) })
  }

  const open = async (changes: ChangeSummary[], mode: PlayMode) => {
    session += 1
    const own = session
    const [change, ...queue] = changes
    if (!change) return
    const facts = await load(change.id)
    if (own !== session) return
    const isWelcome = mode === 'review' || isFree()
    if (!facts || !isWelcome) {
      if (isWelcome && queue.length > 0) await open(queue, mode)
      else close()
      return
    }
    update({ change, replay: replayOf(facts), elapsed: 0, mode, queue })
    play()
  }

  return {
    state,
    subscribe,
    open,
    close,
    seek: (elapsed) => {
      session += 1
      update({ elapsed, isPlaying: false, mode: 'review', queue: [] })
    },
    ...transportOf({ state, update }, play),
  }
}
