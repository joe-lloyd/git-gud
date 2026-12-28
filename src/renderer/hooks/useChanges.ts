import { useEffect, useState } from 'react'
import { createChangeFeed, type ChangeFeed } from '../lib/changeFeed'
import { createReplayPlayer, type ReplayPlayer } from '../lib/replayPlayer'

const WATCH_KEY = 'changes.watch'
const SEEN_KEY = 'changes.seen:'
const FIELDS_UNDER_THE_REPLAY = '.right-panel-body :is(input, textarea), .graph-center-main :is(input, textarea)'

type View = 'busy' | 'free'

export interface Changes {
  feed: ChangeFeed
  player: ReplayPlayer
}

interface Repository {
  mainPath: string | null
  revision: unknown
  view: View
}

const isTyping = (): boolean => document.activeElement?.matches(FIELDS_UNDER_THE_REPLAY) ?? false

function createChanges(): Changes & { look: (view: View) => void } {
  let current: View = 'free'
  const isFree = () => current === 'free' && !isTyping()
  const player = createReplayPlayer({
    load: (id) => gitApi.getChangeFacts(id),
    nextFrame: (draw) => { requestAnimationFrame(draw) },
    later: (run, delay) => { setTimeout(run, delay) },
    isFree,
  })
  const feed = createChangeFeed({
    read: (limit) => gitApi.getChanges(limit),
    isFree,
    player,
    memory: {
      recall: (repo) => localStorage.getItem(SEEN_KEY + repo),
      remember: (repo, note) => { localStorage.setItem(SEEN_KEY + repo, note) },
    },
    isWatching: localStorage.getItem(WATCH_KEY) !== '0',
  })
  return { feed, player, look: (view) => { current = view } }
}

export function useChanges({ mainPath, revision, view }: Repository): Changes {
  const [changes] = useState(createChanges)
  const { feed, look } = changes

  useEffect(() => { look(view) }, [look, view])

  useEffect(() => { void feed.refresh(mainPath) }, [feed, mainPath, revision])

  useEffect(() => gitApi.onGitActivity((command) => { if (command.kind === 'write') feed.noteOwnCommand(command) }), [feed])

  useEffect(() => feed.subscribe(() => { localStorage.setItem(WATCH_KEY, feed.state().isWatching ? '1' : '0') }), [feed])

  return changes
}
