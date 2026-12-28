import { useEffect, useState } from 'react'
import { createChangeFeed, type ChangeFeed } from '../lib/changeFeed'
import { createReplayPlayer, type ReplayPlayer } from '../lib/replayPlayer'

const WATCH_KEY = 'changes.watch'
const SEEN_KEY = 'changes.seen:'
const FIELDS_UNDER_THE_REPLAY = '.right-panel-body :is(input, textarea), .graph-center-main :is(input, textarea)'

export interface Changes {
  feed: ChangeFeed
  player: ReplayPlayer
}

interface Repository {
  mainPath: string | null
  revision: unknown
  view: 'busy' | 'free'
}

function createChanges(): Changes {
  const player = createReplayPlayer({
    load: (id) => gitApi.getChangeFacts(id),
    nextFrame: (draw) => { requestAnimationFrame(draw) },
    later: (run, delay) => { setTimeout(run, delay) },
  })
  const feed = createChangeFeed({
    read: (limit) => gitApi.getChanges(limit),
    player,
    memory: {
      recall: (repo) => localStorage.getItem(SEEN_KEY + repo),
      remember: (repo, note) => { localStorage.setItem(SEEN_KEY + repo, note) },
    },
    isWatching: localStorage.getItem(WATCH_KEY) !== '0',
  })
  return { feed, player }
}

const isTyping = (): boolean => document.activeElement?.matches(FIELDS_UNDER_THE_REPLAY) ?? false

export function useChanges({ mainPath, revision, view }: Repository): Changes {
  const [changes] = useState(createChanges)
  const { feed } = changes

  useEffect(() => { void feed.refresh(mainPath, isTyping() ? 'busy' : view) }, [feed, mainPath, revision, view])

  useEffect(() => gitApi.onGitActivity(({ kind, ts, durationMs }) => {
    if (kind === 'write') feed.noteOwnWrite(ts, ts + durationMs)
  }), [feed])

  useEffect(() => feed.subscribe(() => { localStorage.setItem(WATCH_KEY, feed.state().isWatching ? '1' : '0') }), [feed])

  return changes
}
