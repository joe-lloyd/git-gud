import { momentAt, type ChangeSummary } from '@gitgud/peer-protocol'
import { useMinuteTick } from '../../hooks/useMinuteTick'
import { useStore } from '../../hooks/useStore'
import type { Changes } from '../../hooks/useChanges'
import type { PlayerState } from '../../lib/replayPlayer'
import { Button } from '../../ui/Button'
import { penClass } from './pen'

const MOST_PLAYED_AT_ONCE = 10

const stepOf = ({ replay, elapsed }: PlayerState): number => (replay ? momentAt(replay.steps, elapsed).index : -1)

function ageOf(at: number): string {
  const minutes = Math.max(0, Math.round(Date.now() / 60_000 - at / 60))
  if (minutes < 60) return minutes === 0 ? 'now' : `${String(minutes)}m`
  const hours = Math.round(minutes / 60)
  return hours < 24 ? `${String(hours)}h` : `${String(Math.round(hours / 24))}d`
}

const stateOf = (step: number, current: number): string => {
  if (step === current) return 'is-current'
  return step < current ? 'is-done' : ''
}

const Steps = ({ player }: Pick<Changes, 'player'>) => {
  const replay = useStore(player, (state) => state.replay)
  const current = useStore(player, stepOf)
  return (
    <ol className="changes-steps">
      {replay?.steps.map(({ caption }, index) => (
        <li key={`${String(index)}:${caption}`}>
          <Button className={stateOf(index, current)} onClick={() => { player.goToStep(index) }}>{caption}</Button>
        </li>
      ))}
    </ol>
  )
}

interface EntryProps extends Pick<Changes, 'player'> {
  change: ChangeSummary
  isOpen: boolean
  isUnseen: boolean
  onPlay: () => void
}

const Entry = ({ change: { title, actor, at, branch }, isOpen, isUnseen, onPlay, player }: EntryProps) => (
  <li className={`${penClass(actor)}${isOpen ? ' is-open' : ''}`}>
    <Button className="changes-entry" title={`${title}\n${branch}`} onClick={onPlay}>
      {isUnseen && <i className="changes-dot" title="New" />}
      <span className="changes-title">{actor !== null && <b>{actor}</b>} {actor === null ? title : title.replace(/^./, (letter) => letter.toLowerCase())}</span>
      <time>{ageOf(at)}</time>
    </Button>
    {isOpen && <Steps player={player} />}
  </li>
)

export const ChangeLog = ({ changes: { feed, player } }: { changes: Changes }) => {
  useMinuteTick()
  const { changes, unseen, isWatching } = useStore(feed, (state) => state)
  const open = useStore(player, (state) => state.change?.id)
  if (changes.length === 0) return null
  const fresh = changes.filter(({ id }) => unseen.includes(id))
  const playable = (fresh.length > 0 ? fresh : changes).slice(0, MOST_PLAYED_AT_ONCE)
  return (
    <section className={`changes${open === undefined ? '' : ' is-playing'}`} aria-label="Changes">
      <header>
        <h3>Changes</h3>
        <Button aria-pressed={isWatching} title="Play new changes as they happen" onClick={() => { feed.watch(!isWatching) }}>{isWatching ? 'Watching' : 'Watch'}</Button>
        <Button onClick={() => { feed.play(playable.toReversed()) }}>{fresh.length > 0 ? `Play ${String(playable.length)} new` : `Play last ${String(playable.length)}`}</Button>
      </header>
      <ol className="changes-list">
        {changes.map((change) => (
          <Entry key={change.id} change={change} isOpen={change.id === open} isUnseen={unseen.includes(change.id)} onPlay={() => { feed.play([change]) }} player={player} />
        ))}
      </ol>
    </section>
  )
}
