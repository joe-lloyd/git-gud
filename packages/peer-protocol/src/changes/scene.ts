import { PHASES, type Moment, mix, ramp } from "./timeline";
import type { Card, DiffLine, Lane, Motion, Replay, Step, View } from "./types";
import { type Cut, type Flash, type Wire, wiresOf } from "./wires";

export const ROW_HEIGHT = 36;
export const LANE_WIDTH = 18;
const LEFT = 20;
const TOP = 8;
const REACH = 46;
const SOFT = 0.34;

export interface NodeFrame {
  id: string;
  x: number;
  y: number;
  lane: Lane;
  opacity: number;
  isLifted: boolean;
  isDraft: boolean;
}

export interface Highlight {
  tone: "cut" | "pen";
  width: number;
  alpha: number;
}

export interface TipFrame {
  name: string;
  lane: Lane;
  size: number;
}

export interface RowFrame {
  id: string;
  top: number;
  shift: number;
  opacity: number;
  lift: number;
  isLifted: boolean;
  isFirst: boolean;
  isLast: boolean;
  nodeX: number;
  highlight: Highlight;
  strike: number;
  card: Card;
  words: DiffLine[];
  tips: TipFrame[];
}

export interface Frame {
  progress: number;
  indent: number;
  rows: RowFrame[];
  nodes: NodeFrame[];
  wires: Wire[];
  cuts: Cut[];
  flashes: Flash[];
}

interface Place {
  index: number;
  lane: Lane;
}

interface Pose {
  index: number;
  lane: number;
  shift: number;
  opacity: number;
}

export interface Shot {
  step: Step;
  progress: number;
  from: View;
  to: View;
  phase: (name: "carry" | "cut" | "in" | "join" | "out") => number;
}

const NOWHERE: Card = { subject: "", author: "", sha: "" };

const placesOf = ({ rows }: View): Map<string, Place> => new Map(rows.map(({ id, lane }, index) => [id, { index, lane }]));

const CARRIED = new Set<Motion>(["copy", "fold", "move"]);

const isCarried = ({ step }: Shot, id: string): boolean => CARRIED.has(step.motion) && step.hot.includes(id);

const reach = ({ phase }: Shot): number => REACH * phase("out") * (1 - phase("in"));

function between(from: Place, to: Place, shot: Shot): { index: number; lane: number } {
  const carry = shot.phase("carry");
  return { index: mix(from.index, to.index, carry), lane: mix(from.lane, to.lane, carry) };
}

function arriving(to: Place, shot: Shot): Pose {
  const source = placesOf(shot.from).get(shot.step.target);
  if (source && shot.step.motion === "copy") return { ...between(source, to, shot), shift: reach(shot), opacity: ramp(shot.progress, [0.14, 0.18]) };
  return { ...to, shift: REACH * (1 - shot.phase("in")), opacity: ramp(shot.progress, [0.2, 0.32]) };
}

function leaving(from: Place, shot: Shot): Pose {
  const [before, after] = [placesOf(shot.from).get(shot.step.target), placesOf(shot.to).get(shot.step.target)];
  if (before && after && shot.step.motion === "fold") {
    const target = between(before, after, shot);
    return { index: mix(from.index, target.index, shot.phase("carry")), lane: from.lane, shift: reach(shot), opacity: 1 - ramp(shot.progress, [0.68, 0.71]) };
  }
  return { ...from, shift: REACH * 1.8 * shot.phase("out"), opacity: 1 - ramp(shot.progress, [0.36, 0.48]) };
}

function poseOf(id: string, shot: Shot): Pose | null {
  const [from, to] = [placesOf(shot.from).get(id), placesOf(shot.to).get(id)];
  if (from && to) return { ...between(from, to, shot), shift: isCarried(shot, id) ? reach(shot) : 0, opacity: 1 };
  if (to) return arriving(to, shot);
  return from ? leaving(from, shot) : null;
}

function laneOf(id: string, { from, to, phase }: Shot): Lane {
  const [before, after] = [placesOf(from).get(id), placesOf(to).get(id)];
  const [early, late] = [before ?? after, after ?? before];
  return (phase("carry") > 0.5 ? late : early)?.lane ?? 0;
}

function nodeOf(id: string, pose: Pose, shot: Shot): NodeFrame {
  return {
    id,
    x: LEFT + LANE_WIDTH * pose.lane + pose.shift,
    y: TOP + ROW_HEIGHT * (pose.index + 0.5),
    lane: laneOf(id, shot),
    opacity: pose.opacity,
    isLifted: isCarried(shot, id),
    isDraft: (shot.progress < 0.55 ? shot.from : shot.to).draft === id,
  };
}

const QUIET = new Set<Motion>(["mark", "word"]);

function highlightOf(id: string, { step, progress }: Shot): Highlight {
  const isSource = step.motion === "copy" && step.target === id;
  const isHot = isSource || (step.words[id] === undefined && step.hot.includes(id));
  const strength = isSource || QUIET.has(step.motion) ? SOFT : 1;
  return {
    tone: step.motion === "drop" ? "cut" : "pen",
    width: ramp(progress, step.motion === "add" ? [0.24, 0.4] : [0.02, 0.12]),
    alpha: isHot ? strength * (1 - ramp(progress, [0.88, 1])) : 0,
  };
}

function tipsOn(id: string, { from, to, progress }: Shot): TipFrame[] {
  const names = [...new Set([...from.tips, ...to.tips].map(({ name }) => name))];
  return names.flatMap((name) => {
    const [before, after] = [from.tips.find((tip) => tip.name === name && tip.on === id), to.tips.find((tip) => tip.name === name && tip.on === id)];
    const tip = after ?? before;
    if (!tip) return [];
    const leaves = before ? 1 - ramp(progress, [0.4, 0.55]) : 0;
    const comes = after ? ramp(progress, [0.5, 0.68]) : 0;
    return { name, lane: tip.lane, size: before && after ? 1 : Math.max(leaves, comes) };
  });
}

function rowOf(node: NodeFrame, pose: Pose, shot: Shot): RowFrame {
  const { step, progress, from, to, phase } = shot;
  const { id, isLifted } = node;
  const [early, late] = [from.cards[id] ?? to.cards[id], to.cards[id] ?? from.cards[id]];
  const words = step.words[id] ?? [];
  return {
    id,
    top: TOP + ROW_HEIGHT * pose.index,
    shift: pose.shift,
    opacity: pose.opacity,
    lift: isLifted ? Math.min(phase("out"), 1 - phase("join")) : 0,
    isLifted,
    isFirst: step.hot[0] === id,
    isLast: step.hot.at(-1) === id,
    nodeX: node.x - pose.shift,
    highlight: highlightOf(id, shot),
    strike: step.motion === "drop" && step.hot.includes(id) ? ramp(progress, [0.14, 0.26]) : 0,
    card: (progress < 0.5 ? early : late) ?? NOWHERE,
    words,
    tips: tipsOn(id, shot),
  };
}

const widest = ({ rows }: View): number => Math.max(0, ...rows.map(({ lane }) => lane));

function shotOf({ start, steps }: Replay, { index, progress }: Moment): Shot | null {
  const step = steps[index];
  if (!step) return null;
  const spans = PHASES[step.motion];
  const phase: Shot["phase"] = (name) => {
    const span = spans[name];
    return span ? ramp(progress, span) : 0;
  };
  return { step, progress, from: steps[index - 1]?.view ?? start, to: step.view, phase };
}

export function frameAt(replay: Replay, moment: Moment): Frame {
  const shot = shotOf(replay, moment);
  if (!shot) return { progress: 1, indent: 0, rows: [], nodes: [], wires: [], cuts: [], flashes: [] };
  const ids = [...new Set([...shot.from.rows, ...shot.to.rows].map(({ id }) => id))];
  const posed = ids.flatMap((id) => {
    const pose = poseOf(id, shot);
    return pose ? { pose, node: nodeOf(id, pose, shot) } : [];
  });
  const nodes = posed.map(({ node }) => node);
  return {
    progress: shot.progress,
    indent: LEFT + LANE_WIDTH * (1 + mix(widest(shot.from), widest(shot.to), shot.phase("carry"))),
    rows: posed.map(({ node, pose }) => rowOf(node, pose, shot)),
    nodes,
    ...wiresOf(shot, new Map(nodes.map((node) => [node.id, node]))),
  };
}
