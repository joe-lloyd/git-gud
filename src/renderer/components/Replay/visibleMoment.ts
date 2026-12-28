import { momentAt, type Moment, type Step } from '@gitgud/peer-protocol'

export function visibleMoment(steps: Step[], elapsed: number): Moment {
  const moment = momentAt(steps, elapsed)
  const isStill = matchMedia('(prefers-reduced-motion: reduce)').matches
  return isStill ? { ...moment, progress: Math.ceil(moment.progress) } : moment
}
