import { momentAt, type Moment, type Step } from '@gitgud/peer-protocol'

export function visibleMoment(steps: Step[], elapsed: number): Moment {
  const moment = momentAt(steps, elapsed)
  return matchMedia('(prefers-reduced-motion: reduce)').matches ? { ...moment, progress: 1 } : moment
}
