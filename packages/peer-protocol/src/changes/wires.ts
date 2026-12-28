import type { NodeFrame, Shot } from "./scene";
import { PHASES, type Span, mix, ramp } from "./timeline";
import type { Lane, Link, View } from "./types";

export interface Wire {
  path: string;
  lane: Lane;
  opacity: number;
  isAbove: boolean;
}

export interface Cut {
  path: string;
  opacity: number;
}

export interface Flash {
  x: number;
  y: number;
  radius: number;
  opacity: number;
}

interface Drawing {
  wires: Wire[];
  cuts: Cut[];
  flashes: Flash[];
}

type Point = readonly [number, number];

const LOOSE_END = 11;
const ELBOW = 20;
const SLICE = 11;
const SLICE_ANGLE = 2.15;
const LEAN = 0.55;

const distance = ([ax, ay]: Point, [bx, by]: Point): number => Math.hypot(bx - ax, by - ay);

function sizeOf(points: Point[]): number {
  return points.slice(1).reduce((sum, point, index) => sum + distance(points[index] ?? point, point), 0);
}

function pointAt(points: Point[], length: number): { point: Point; index: number } {
  let left = length;
  for (const [index, to] of points.entries()) {
    const from = points[index - 1];
    if (!from) continue;
    const span = distance(from, to);
    if (left <= span || index === points.length - 1) {
      const part = span === 0 ? 0 : Math.min(1, left / span);
      return { point: [mix(from[0], to[0], part), mix(from[1], to[1], part)], index };
    }
    left -= span;
  }
  return { point: points[0] ?? [0, 0], index: 0 };
}

const draw = (points: Point[]): string => `M${points.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join("L")}`;

function firstPart(points: Point[], length: number): string {
  const { point, index } = pointAt(points, length);
  return draw([...points.slice(0, index), point]);
}

function route(child: NodeFrame, parent: NodeFrame, shape: Link["shape"]): Point[] {
  const [top, bottom]: [Point, Point] = [[child.x, child.y], [parent.x, parent.y]];
  if (Math.abs(child.x - parent.x) < 1) return [top, bottom];
  const elbow: Point = shape === "merge" ? [parent.x, child.y + ELBOW] : [child.x, parent.y - ELBOW];
  return [top, elbow, bottom];
}

interface Joint {
  link: Link;
  child: NodeFrame;
  parent: NodeFrame;
}

function looseEnds({ link, child, parent }: Joint, length: number): { child: string; parent: string } {
  const side = Math.sign(parent.lane - child.lane);
  const down: Point = link.shape === "merge" ? [side * ELBOW * LEAN, ELBOW * LEAN] : [0, length];
  const up: Point = link.shape === "fork" ? [-side * ELBOW * LEAN, -ELBOW * LEAN] : [0, -length];
  const end = ({ x, y }: NodeFrame, [dx, dy]: Point): string => firstPart([[x, y], [x + dx, y + dy]], length);
  return { child: end(child, down), parent: end(parent, up) };
}

function pairOf(joint: Joint, paths: { child: string; parent: string }, opacity: number): Wire[] {
  const { child, parent } = joint;
  return [
    { path: paths.child, lane: child.lane, opacity: opacity * child.opacity, isAbove: child.isLifted },
    { path: paths.parent, lane: child.lane, opacity: opacity * parent.opacity, isAbove: parent.isLifted },
  ];
}

function split(joint: Joint, closed: number): { paths: { child: string; parent: string }; points: Point[] } {
  const points = route(joint.child, joint.parent, joint.link.shape);
  const length = mix(LOOSE_END, sizeOf(points) / 2, closed);
  return { points, paths: { child: firstPart(points, length), parent: firstPart(points.toReversed(), length) } };
}

function sliceOf(points: Point[], progress: number, [start, end]: Span): Cut[] {
  const grown = ramp(progress, [start - 0.05, start + 0.01]);
  if (grown === 0) return [];
  const { point, index } = pointAt(points, sizeOf(points) / 2);
  const [from, to] = [points[index - 1] ?? point, points[index] ?? point];
  const angle = Math.atan2(to[1] - from[1], to[0] - from[0]) - SLICE_ANGLE;
  const [dx, dy] = [Math.cos(angle) * SLICE, Math.sin(angle) * SLICE];
  const path = draw([[point[0] - dx, point[1] - dy], [point[0] - dx + 2 * dx * grown, point[1] - dy + 2 * dy * grown]]);
  return [{ path, opacity: 1 - ramp(progress, [start + 0.04, end]) }];
}

function flashAt([x, y]: Point, progress: number, at: number): Flash[] {
  const grown = ramp(progress, [at - 0.03, at + 0.13]);
  return grown === 1 || progress <= at - 0.03 ? [] : [{ x, y, radius: 3 + 9 * grown, opacity: 1 - grown }];
}

const EMPTY: Drawing = { wires: [], cuts: [], flashes: [] };

function severed(joint: Joint, { step, progress, phase }: Shot): Drawing {
  const { cut } = PHASES[step.motion];
  if (!cut) return { ...EMPTY, wires: pairOf(joint, split(joint, 1).paths, 1 - phase("carry")) };
  if (progress > cut[1]) return { ...EMPTY, wires: pairOf(joint, looseEnds(joint, LOOSE_END), 1 - phase("join")) };
  const { paths, points } = split(joint, 1 - phase("cut"));
  return { ...EMPTY, wires: pairOf(joint, paths, 1), cuts: sliceOf(points, progress, cut) };
}

function joined(joint: Joint, { step, progress, phase }: Shot): Drawing {
  const { join } = PHASES[step.motion];
  if (!join) return { ...EMPTY, wires: pairOf(joint, split(joint, 1).paths, phase("carry")) };
  if (progress < join[0]) {
    const grown = LOOSE_END * ramp(progress, [join[0] - 0.12, join[0] - 0.01]);
    return grown === 0 ? EMPTY : { ...EMPTY, wires: pairOf(joint, looseEnds(joint, grown), 1) };
  }
  const { paths, points } = split(joint, phase("join"));
  return { ...EMPTY, wires: pairOf(joint, paths, 1), flashes: flashAt(pointAt(points, sizeOf(points) / 2).point, progress, join[1]) };
}

function linksOf({ links, rows }: View): Map<string, Link> {
  const lanes = new Map(rows.map(({ id, lane }) => [id, lane]));
  return new Map(links.map((link) => [[link.child, lanes.get(link.child), link.parent, lanes.get(link.parent)].join(" "), link]));
}

function foldFlash({ step, progress }: Shot, nodes: Map<string, NodeFrame>): Flash[] {
  const node = nodes.get(step.target);
  const grown = ramp(progress, [0.68, 0.86]);
  if (!node || grown === 0 || grown === 1 || step.motion !== "fold") return [];
  return [{ x: node.x, y: node.y, radius: 6 + 11 * grown, opacity: 1 - grown }];
}

export function wiresOf(shot: Shot, nodes: Map<string, NodeFrame>): Drawing {
  const [before, after] = [linksOf(shot.from), linksOf(shot.to)];
  const drawings = [...new Map([...before, ...after])].map(([key, link]) => {
    const [child, parent] = [nodes.get(link.child), nodes.get(link.parent)];
    if (!child || !parent) return EMPTY;
    const joint = { link, child, parent };
    const isWhole = shot.step.motion !== "move" && shot.step.hot.includes(link.child) && shot.step.hot.includes(link.parent);
    if (isWhole || (before.has(key) && after.has(key))) {
      const path = draw(route(child, parent, link.shape));
      return { ...EMPTY, wires: [{ path, lane: child.lane, opacity: Math.min(child.opacity, parent.opacity), isAbove: child.isLifted }] };
    }
    return before.has(key) ? severed(joint, shot) : joined(joint, shot);
  });
  return {
    wires: drawings.flatMap(({ wires }) => wires),
    cuts: drawings.flatMap(({ cuts }) => cuts),
    flashes: [...drawings.flatMap(({ flashes }) => flashes), ...foldFlash(shot, nodes)],
  };
}
