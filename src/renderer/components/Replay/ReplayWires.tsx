import type { Frame } from '@gitgud/peer-protocol'

interface ReplayWiresProps {
  frame: Frame
  layer: 'above' | 'below'
}

export const ReplayWires = ({ frame, layer }: ReplayWiresProps) => {
  const isAbove = layer === 'above'
  return (
    <svg className={`replay-wires is-${layer}`} aria-hidden>
      {frame.wires.filter((wire) => wire.isAbove === isAbove).map(({ path, lane, opacity }, index) => (
        <path key={index} className={`replay-wire lane-${String(lane)}`} d={path} opacity={opacity} />
      ))}
      {frame.nodes.filter((node) => node.isLifted === isAbove).map(({ id, x, y, lane, opacity, isDraft }) => (
        <circle key={id} className={`replay-node lane-${String(lane)}${isDraft ? ' is-draft' : ''}`} cx={x} cy={y} r={6} opacity={opacity} />
      ))}
      {isAbove && frame.cuts.map(({ path, opacity }) => <path key={path} className="replay-cut" d={path} opacity={opacity} />)}
      {isAbove && frame.flashes.map(({ x, y, radius, opacity }) => (
        <circle key={`${String(x)}:${String(y)}`} className="replay-flash" cx={x} cy={y} r={radius} opacity={opacity} />
      ))}
    </svg>
  )
}
