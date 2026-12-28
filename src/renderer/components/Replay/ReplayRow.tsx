import { ROW_HEIGHT, type Highlight, type RowFrame, type TipFrame } from '@gitgud/peer-protocol'
import { MovingWords } from './MovingWords'

interface ReplayRowProps {
  row: RowFrame
  indent: number
  progress: number
}

const isCovered = ({ width, alpha }: Highlight): boolean => alpha > 0.5 && width > 0.6

const TipPill = ({ tip: { name, lane, size } }: { tip: TipFrame }) => (
  <span className={`replay-tip lane-${String(lane)}`} style={{ gridTemplateColumns: `${String(size)}fr`, opacity: size }}>
    <span><b>{name}</b></span>
  </span>
)

const Subject = ({ row: { card, words, highlight, strike }, progress }: Pick<ReplayRowProps, 'progress' | 'row'>) => (
  <span className={`replay-subject${isCovered(highlight) ? ' is-ink' : ''}`}>
    <i className={`replay-swipe is-${highlight.tone}`} style={{ transform: `scaleX(${String(highlight.width)})`, opacity: highlight.alpha }} />
    <span className="replay-text">{words.length > 0 ? <MovingWords words={words} progress={progress} /> : card.subject}</span>
    <i className="replay-strike" style={{ transform: `scaleX(${String(strike)})` }} />
  </span>
)

const edgeOf = ({ isFirst, isLast }: RowFrame): string => `${isFirst ? ' is-first' : ''}${isLast ? ' is-last' : ''}`

export const ReplayRow = ({ row, indent, progress }: ReplayRowProps) => (
  <div
    className={`replay-row${row.isLifted ? ' is-lifted' : ''}${row.isFirst ? ' is-followed' : ''}`}
    style={{ height: ROW_HEIGHT, right: Math.max(0, row.shift), paddingLeft: indent, opacity: row.opacity, transform: `translate(${String(row.shift)}px, ${String(row.top)}px)` }}
  >
    <i className={`replay-card${edgeOf(row)}`} style={{ left: row.nodeX - 16, opacity: row.lift }} />
    {row.tips.map((tip) => <TipPill key={tip.name} tip={tip} />)}
    <Subject row={row} progress={progress} />
    <span className="replay-author">{row.card.author}</span>
    <span className="replay-sha mono">{row.card.sha}</span>
  </div>
)
