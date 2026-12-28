import { frameAt } from '@gitgud/peer-protocol'
import { useEffect, useRef } from 'react'
import { useStore } from '../../hooks/useStore'
import type { ReplayPlayer } from '../../lib/replayPlayer'
import { visibleMoment } from './visibleMoment'
import { penClass } from './pen'
import { ReplayControls } from './ReplayControls'
import { ReplayRow } from './ReplayRow'
import { ReplayWires } from './ReplayWires'
import './Replay.css'

export const ReplayStage = ({ player }: { player: ReplayPlayer }) => {
  const { change, replay, elapsed, isPlaying } = useStore(player, (state) => state)
  const isOpen = replay !== null
  const graph = useRef<HTMLDivElement>(null)
  const { index } = visibleMoment(replay?.steps ?? [], elapsed)

  useEffect(() => { graph.current?.querySelector('.is-followed')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) }, [index, change])

  useEffect(() => {
    if (!isOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopImmediatePropagation()
      player.close()
    }
    addEventListener('keydown', onKey, { capture: true })
    return () => { removeEventListener('keydown', onKey, { capture: true }) }
  }, [isOpen, player])

  if (!replay || !change) return null
  const moment = visibleMoment(replay.steps, elapsed)
  const frame = frameAt(replay, moment)
  return (
    <section className={`replay ${penClass(change.actor)}`} aria-label={`Replay: ${change.title}`}>
      <div className="replay-graph" ref={graph}>
        <ReplayWires frame={frame} layer="below" />
        {frame.rows.map((row) => <ReplayRow key={row.id} row={row} indent={frame.indent} progress={frame.progress} />)}
        <ReplayWires frame={frame} layer="above" />
      </div>
      <div className="replay-player">
        <p aria-live="polite">{replay.steps[moment.index]?.caption}</p>
        <ReplayControls player={player} replay={replay} elapsed={elapsed} isPlaying={isPlaying} />
      </div>
    </section>
  )
}
