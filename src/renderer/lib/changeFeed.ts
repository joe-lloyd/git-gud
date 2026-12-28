import { totalLength, type ChangeKind, type ChangeSummary } from '@gitgud/peer-protocol'
import type { ReplayPlayer } from './replayPlayer'
import { createStore, type Store } from './store'

interface FeedState {
  repo: string | null
  changes: ChangeSummary[]
  unseen: string[]
  isWatching: boolean
}

interface FeedMemory {
  recall: (repo: string) => string | null
  remember: (repo: string, note: string) => void
}

export interface ChangeFeed extends Pick<Store<FeedState>, 'state' | 'subscribe'> {
  refresh: (repo: string | null, view: 'busy' | 'free') => Promise<void>
  noteOwnWrite: (start: number, end: number) => void
  watch: (isWatching: boolean) => void
  play: (changes: ChangeSummary[]) => void
}

interface FeedEngine {
  read: (limit: number) => Promise<ChangeSummary[]>
  player: ReplayPlayer
  memory: FeedMemory
  isWatching: boolean
}

const SHOWN = 40
const MOST_QUEUED = 3
const CLOCK_SLACK = 1500
const REMEMBERED_WRITES = 50
const NOT_WORTH_INTERRUPTING = new Set<ChangeKind>(['start', 'update'])

function createOwnWrites() {
  let writes: (readonly [number, number])[] = []
  return {
    note: (start: number, end: number) => { writes = [...writes, [start, end] as const].slice(-REMEMBERED_WRITES) },
    includes: ({ at }: ChangeSummary): boolean =>
      writes.some(([start, end]) => at * 1000 >= start - CLOCK_SLACK && at * 1000 <= end + CLOCK_SLACK),
  }
}

const noteOf = ({ changes, unseen }: FeedState): string => [String(changes[0]?.at ?? 0), ...unseen].join('\n')

function unseenSince(note: string | null, changes: ChangeSummary[]): string[] {
  if (note === null) return []
  const [newest, ...left] = note.split('\n')
  return changes.filter(({ id, at }) => at > Number(newest) || left.includes(id)).map(({ id }) => id)
}

function playLive(player: ReplayPlayer, fresh: ChangeSummary[]) {
  const worth = fresh.filter(({ kind }) => !NOT_WORTH_INTERRUPTING.has(kind)).slice(0, MOST_QUEUED)
  const { change, mode, queue } = player.state()
  const isReviewing = mode === 'review' && change !== null
  if (isReviewing || worth.length === 0 || queue.length > 0) return
  void player.open(worth.toReversed(), 'live')
}

export function createChangeFeed({ read, player, memory, isWatching }: FeedEngine): ChangeFeed {
  const { state, subscribe, update } = createStore<FeedState>({ repo: null, changes: [], unseen: [], isWatching })
  const ownWrites = createOwnWrites()
  let latest = 0

  const show = (next: Partial<FeedState>) => {
    update(next)
    const { repo, changes } = state()
    if (repo !== null && changes.length > 0) memory.remember(repo, noteOf(state()))
  }

  const markSeen = (ids: string[]) => {
    const { unseen } = state()
    const left = unseen.filter((id) => !ids.includes(id))
    if (left.length < unseen.length) show({ unseen: left })
  }

  player.subscribe(() => {
    const { change, replay, elapsed } = player.state()
    if (change && replay && elapsed >= totalLength(replay.steps)) markSeen([change.id])
  })

  return {
    state,
    subscribe,
    refresh: async (repo, view) => {
      latest += 1
      const own = latest
      const changes = repo === null ? [] : await read(SHOWN)
      if (own !== latest) return
      const before = state()
      if (before.repo !== repo) {
        player.close()
        show({ repo, changes, unseen: repo === null ? [] : unseenSince(memory.recall(repo), changes) })
        return
      }
      const known = new Set(before.changes.map(({ id }) => id))
      const newest = before.changes[0]?.at ?? 0
      const fresh = changes.filter((change) => change.at >= newest && !known.has(change.id) && !ownWrites.includes(change))
      const unseen = new Set([...fresh.map(({ id }) => id), ...before.unseen])
      show({ changes, unseen: changes.map(({ id }) => id).filter((id) => unseen.has(id)) })
      if (view === 'free' && before.isWatching) playLive(player, fresh)
    },
    noteOwnWrite: ownWrites.note,
    watch: (next) => { update({ isWatching: next }) },
    play: (changes) => {
      markSeen(changes.map(({ id }) => id))
      void player.open(changes, 'review')
    },
  }
}
