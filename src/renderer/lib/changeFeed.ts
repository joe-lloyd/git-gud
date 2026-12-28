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

interface OwnCommand {
  args: string[]
  ts: number
  durationMs: number
}

export interface ChangeFeed extends Pick<Store<FeedState>, 'state' | 'subscribe'> {
  refresh: (repo: string | null) => Promise<void>
  noteOwnCommand: (command: OwnCommand) => void
  watch: (isWatching: boolean) => void
  play: (changes: ChangeSummary[]) => void
}

interface FeedEngine {
  read: (limit: number) => Promise<ChangeSummary[] | null>
  isFree: () => boolean
  player: ReplayPlayer
  memory: FeedMemory
  isWatching: boolean
}

const NOTHING = { repo: null, changes: [], unseen: [] }
const SHOWN = 40
const MOST_QUEUED = 3
const CLOCK_SLACK = 1500
const REMEMBERED_WRITES = 50
const MOVES_A_BRANCH = new Set(['am', 'branch', 'checkout', 'cherry-pick', 'merge', 'pull', 'rebase', 'reset', 'revert', 'switch'])
const INTO_A_BRANCH = /^[^:]+:[^:/][^:]*$/
const NOT_WORTH_INTERRUPTING = new Set<ChangeKind>(['start', 'update'])

function doesMoveABranch(args: string[]): boolean {
  if (args.includes('commit')) return true
  if (args.includes('fetch')) return args.some((word) => INTO_A_BRANCH.test(word))
  return !args.includes('--') && args.some((word) => MOVES_A_BRANCH.has(word))
}

function createOwnWrites() {
  let writes: (readonly [number, number])[] = []
  return {
    note: ({ args, ts, durationMs }: OwnCommand) => {
      if (doesMoveABranch(args)) writes = [...writes, [ts, ts + durationMs] as const].slice(-REMEMBERED_WRITES)
    },
    includes: ({ at }: ChangeSummary): boolean =>
      writes.some(([start, end]) => at * 1000 >= start - CLOCK_SLACK && at * 1000 <= end + CLOCK_SLACK),
  }
}

const moveOf = (id: string): string => id.split('@').at(-1) ?? id

function noteOf({ changes, unseen }: FeedState): string {
  const seen = changes.map(({ id }) => id).filter((id) => !unseen.includes(id)).map((id) => moveOf(id))
  return [String(changes.at(-1)?.at ?? 0), ...seen].join('\n')
}

function unseenSince(note: string | null, changes: ChangeSummary[]): string[] {
  if (note === null) return []
  const [oldest, ...seen] = note.split('\n')
  return changes.filter(({ id, at }) => at >= Number(oldest) && !seen.includes(moveOf(id))).map(({ id }) => id)
}

function freshIn(before: FeedState, changes: ChangeSummary[]): ChangeSummary[] {
  const known = new Set(before.changes.map(({ id }) => moveOf(id)))
  const newest = before.changes[0]?.at ?? 0
  return changes.filter(({ id, at }) => at >= newest && !known.has(moveOf(id)))
}

function playLive(player: ReplayPlayer, fresh: ChangeSummary[]) {
  const worth = fresh.filter(({ kind }) => !NOT_WORTH_INTERRUPTING.has(kind)).slice(0, MOST_QUEUED)
  const { change, mode, queue } = player.state()
  const isReviewing = mode === 'review' && change !== null
  if (isReviewing || worth.length === 0 || queue.length > 0) return
  void player.open(worth.toReversed(), 'live')
}

export function createChangeFeed({ read, isFree, player, memory, isWatching }: FeedEngine): ChangeFeed {
  const { state, subscribe, update } = createStore<FeedState>({ repo: null, changes: [], unseen: [], isWatching })
  const ownWrites = createOwnWrites()
  let latest = 0

  const show = (next: Partial<FeedState>) => {
    update(next)
    const { repo, changes } = state()
    if (repo !== null && changes.length > 0) memory.remember(repo, noteOf(state()))
  }

  const recall = (repo: string | null): string | null => (repo === null ? null : memory.recall(repo))

  const markSeen = (seen: string) => {
    const { unseen } = state()
    if (unseen.includes(seen)) show({ unseen: unseen.filter((id) => id !== seen) })
  }

  player.subscribe(() => {
    const { change, replay, elapsed, mode } = player.state()
    if (change && replay && (mode === 'review' || elapsed >= totalLength(replay.steps))) markSeen(change.id)
  })

  return {
    state,
    subscribe,
    refresh: async (repo) => {
      latest += 1
      const own = latest
      if (state().repo !== repo) {
        player.close()
        update(NOTHING)
      }
      const changes = repo === null ? [] : await read(SHOWN)
      if (changes === null || own !== latest) return
      const before = state()
      if (before.repo !== repo) {
        show({ repo, changes, unseen: unseenSince(recall(repo), changes) })
        return
      }
      const fresh = freshIn(before, changes).filter((change) => !ownWrites.includes(change))
      const unseen = new Set([...fresh.map(({ id }) => id), ...before.unseen].map((id) => moveOf(id)))
      show({ changes, unseen: changes.map(({ id }) => id).filter((id) => unseen.has(moveOf(id))) })
      if (before.isWatching && isFree()) playLive(player, fresh)
    },
    noteOwnCommand: ownWrites.note,
    watch: (next) => {
      update({ isWatching: next })
      const { change, mode } = player.state()
      if (!next && (change === null || mode === 'live')) player.close()
    },
    play: (changes) => { void player.open(changes, 'review') },
  }
}
