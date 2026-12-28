import { ramp, type DiffLine, type DiffMark } from '@gitgud/peer-protocol'

interface MovingWordsProps {
  words: DiffLine[]
  progress: number
}

const NAMES: Record<DiffMark, string> = { ' ': 'kept', '-': 'gone', '+': 'new' }

const widthOf = (mark: DiffMark, place: number, progress: number): number => {
  if (mark === ' ') return 1
  return mark === '-' ? 1 - ramp(progress, [0.42, 0.6]) : ramp(progress, [0.52 + 0.24 * place, 0.6 + 0.24 * place])
}

const glowOf = (mark: DiffMark, progress: number): number => (mark === '-' ? ramp(progress, [0.06, 0.24]) : 1 - ramp(progress, [0.9, 1]))

const split = (text: string): string[] => text.match(/\S+\s*/g) ?? []

export const MovingWords = ({ words, progress }: MovingWordsProps) => (
  <>
    {words.flatMap(({ mark, text }, index) => split(text).map((word, part, parts) => (
      <span
        key={`${String(index)}:${String(part)}`}
        className={`replay-word is-${NAMES[mark]}${glowOf(mark, progress) > 0.5 ? ' is-lit' : ''}`}
        style={{ gridTemplateColumns: `${String(widthOf(mark, part / parts.length, progress))}fr` }}
      >
        <span>{word}</span>
      </span>
    )))}
  </>
)
