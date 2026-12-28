import type { Motion, Step } from "./types";

export type Span = readonly [number, number];

interface Phases {
  cut?: Span;
  out?: Span;
  carry: Span;
  in?: Span;
  join?: Span;
}

export interface Moment {
  index: number;
  progress: number;
}

const PACE = 0.87;
const LARGE_PIECE = 2;
const EXTRA_FOR_LARGE = 800;
const LENGTH: Record<Motion, number> = { mark: 2400, add: 2600, word: 3000, drop: 3200, move: 3800, copy: 3800, fold: 3800 };

const MOVE: Phases = { cut: [0.12, 0.24], out: [0.25, 0.35], carry: [0.36, 0.58], in: [0.59, 0.69], join: [0.7, 0.8] };

export const PHASES: Record<Motion, Phases> = {
  move: MOVE,
  fold: MOVE,
  copy: { out: [0.16, 0.29], carry: [0.3, 0.56], in: [0.57, 0.68], join: [0.69, 0.8] },
  drop: { cut: [0.12, 0.24], out: [0.26, 0.48], carry: [0.5, 0.66], join: [0.67, 0.78] },
  add: { carry: [0.03, 0.2], in: [0.21, 0.42], join: [0.45, 0.58] },
  mark: { carry: [0.3, 0.6] },
  word: { carry: [0.3, 0.6] },
};

export function ramp(progress: number, [from, to]: Span): number {
  const part = Math.min(1, Math.max(0, (progress - from) / (to - from)));
  return part * part * (3 - 2 * part);
}

export const mix = (from: number, to: number, part: number): number => from + (to - from) * part;

export function lengthOf(motion: Motion, pieces: number): number {
  const extra = motion === "move" && pieces > LARGE_PIECE ? EXTRA_FOR_LARGE : 0;
  return Math.round((LENGTH[motion] + extra) * PACE);
}

export const totalLength = (steps: Step[]): number => steps.reduce((sum, { length }) => sum + length, 0);

export const startOf = (steps: Step[], index: number): number => totalLength(steps.slice(0, index));

export function momentAt(steps: Step[], elapsed: number): Moment {
  const later = steps.findIndex((step, index) => elapsed < startOf(steps, index) + step.length);
  const index = later === -1 ? steps.length - 1 : later;
  const length = steps[index]?.length ?? 1;
  return { index, progress: Math.min(1, Math.max(0, (elapsed - startOf(steps, index)) / length)) };
}
