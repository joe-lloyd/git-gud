import { startOf, totalLength, type Replay } from '@gitgud/peer-protocol'
import type { ReplayPlayer } from '../../lib/replayPlayer'
import { Button } from '../../ui/Button'
import { Slider } from '../../ui/Slider'
import { Icon } from '../Icons/Icon'

interface ReplayControlsProps {
  player: ReplayPlayer
  replay: Replay
  elapsed: number
  isPlaying: boolean
}

export const ReplayControls = ({ player, replay: { steps }, elapsed, isPlaying }: ReplayControlsProps) => {
  const length = totalLength(steps)
  return (
    <div className="replay-controls">
      <Button aria-label="Previous step" onClick={() => { player.skip(-1) }}><Icon name="skip-back" size={16} /></Button>
      <Button className="replay-play" aria-label={isPlaying ? 'Pause' : 'Play'} onClick={player.toggle}><Icon name={isPlaying ? 'pause' : 'play'} size={15} /></Button>
      <Button aria-label="Next step" onClick={() => { player.skip(1) }}><Icon name="skip-forward" size={16} /></Button>
      <Button onClick={() => { player.seek(0) }}>Before</Button>
      <div className="replay-track">
        <progress value={elapsed} max={length} />
        <Slider aria-label="Position in the replay" min={0} max={length} step={10} value={elapsed} onSlide={player.seek} />
        {steps.slice(1).map((step, index) => <i key={`${String(index)}:${step.caption}`} style={{ left: `${String((100 * startOf(steps, index + 1)) / length)}%` }} />)}
      </div>
      <Button onClick={() => { player.seek(length) }}>After</Button>
      <Button onClick={player.close}>Close</Button>
    </div>
  )
}
