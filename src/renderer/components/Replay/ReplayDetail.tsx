import { ramp, type DiffLine, type DiffMark, type FileChange, type Step } from '@gitgud/peer-protocol'
import { useStore } from '../../hooks/useStore'
import type { ReplayPlayer } from '../../lib/replayPlayer'
import { visibleMoment } from './visibleMoment'
import { MovingWords } from './MovingWords'
import { penClass } from './pen'

const LINE_HEIGHT = 20
const MOST_FILES = 12
const NAMES: Record<DiffMark, string> = { ' ': 'kept', '-': 'gone', '+': 'new' }

interface LineLook {
  height: number
  swipe: number
  glow: number
}

function lookOf(mark: DiffMark, progress: number): LineLook {
  if (mark === '-') return { height: 1 - ramp(progress, [0.44, 0.6]), swipe: ramp(progress, [0.05, 0.25]), glow: 1 }
  if (mark === '+') return { height: ramp(progress, [0.48, 0.6]), swipe: ramp(progress, [0.56, 0.74]), glow: 1 - ramp(progress, [0.92, 1]) }
  return { height: 1, swipe: 0, glow: 0 }
}

const ChangedLine = ({ line: { mark, text }, progress }: { line: DiffLine; progress: number }) => {
  const { height, swipe, glow } = lookOf(mark, progress)
  return (
    <div className={`replay-line mono is-${NAMES[mark]}${swipe > 0.5 && glow > 0.5 ? ' is-lit' : ''}`} style={{ height: LINE_HEIGHT * height }}>
      <i style={{ transform: `scaleX(${String(swipe)})`, opacity: glow }} />
      {text}
    </div>
  )
}

const ChangedFile = ({ file: { path, lines }, progress }: { file: FileChange; progress: number }) => (
  <section>
    <h4 title={path}>{path}</h4>
    {lines.map((line, index) => <ChangedLine key={`${String(index)}${line.mark}${line.text}`} line={line} progress={progress} />)}
  </section>
)

const Title = ({ step: { detail, words, view }, progress }: { step: Step; progress: number }) => {
  const moving = words[detail.card]
  return <h3>{moving ? <MovingWords words={moving} progress={progress} /> : (view.cards[detail.card]?.subject ?? detail.title)}</h3>
}

export const ReplayDetail = ({ player }: { player: ReplayPlayer }) => {
  const { change, replay, elapsed } = useStore(player, (state) => state)
  if (!replay || !change) return null
  const { index, progress } = visibleMoment(replay.steps, elapsed)
  const step = replay.steps[index]
  if (!step) return null
  const hidden = step.detail.files.length - MOST_FILES
  return (
    <aside className={`replay-detail ${penClass(change.actor)}`} aria-label="What changed">
      <Title step={step} progress={progress} />
      {step.detail.files.slice(0, MOST_FILES).map((file) => <ChangedFile key={file.path} file={file} progress={progress} />)}
      {hidden > 0 && <p>and {hidden} more files</p>}
    </aside>
  )
}
