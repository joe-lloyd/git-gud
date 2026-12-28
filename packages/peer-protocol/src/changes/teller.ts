import { lengthOf } from "./timeline";
import type { ChangeFacts, CommitFacts, Detail, DiffLine, FileChange, Motion, Replay, Step } from "./types";
import { type Cast, type Scenery, type Stage, castOf, joinCasts, viewOf } from "./view";

export interface Beat {
  motion: Motion;
  caption: string;
  detail: Detail;
  change?: Partial<Stage>;
  hot?: string[];
  target?: string;
  words?: Record<string, DiffLine[]>;
}

export interface Teller {
  play: (beat: Beat) => void;
  stage: () => Stage;
  ground: string;
  replay: () => Replay;
}

export function tellerOf(scenery: Scenery, start: Stage): Teller {
  let current = start;
  const steps: Step[] = [];
  return {
    play: ({ motion, caption, detail, change = {}, hot = [], target = "", words = {} }) => {
      current = { ...current, ...change, cards: { ...current.cards, ...change.cards } };
      steps.push({ motion, caption, detail, hot, target, words, view: viewOf(scenery, current), length: lengthOf(motion, hot.length) });
    },
    stage: () => current,
    ground: scenery.upstream.ids[0] ?? scenery.context[0]?.id ?? "",
    replay: () => ({ start: viewOf(scenery, start), steps }),
  };
}

export function firstStage({ summary, context, upstream, other }: ChangeFacts, branch: Cast): Stage {
  const shown = [upstream.commits, other.commits, ...context.map((commit) => [commit])].map((commits) => castOf(commits, () => false));
  return {
    branch: branch.ids,
    tip: summary.kind === "start" ? "" : (branch.ids[0] ?? context[0]?.sha ?? ""),
    draft: "",
    isMoved: false,
    isJoined: false,
    cards: joinCasts([...shown, branch]).cards,
  };
}

export const placeOf = ({ upstream }: ChangeFacts): string => (upstream.name === "" ? "newer commits" : upstream.name);

export const quote = (text: string): string => `“${text}”`;

export const count = (amount: number, noun: string): string => `${String(amount)} ${noun}${amount === 1 ? "" : "s"}`;

export const settled = (files: FileChange[]): FileChange[] =>
  files.map((file) => ({ ...file, lines: file.lines.filter(({ mark }) => mark !== "-").map(({ text }) => ({ mark: " ", text })) }));

export const removed = (files: FileChange[]): FileChange[] =>
  files.map((file) => ({ ...file, lines: file.lines.filter(({ mark }) => mark === "+").map(({ text }) => ({ mark: "-", text })) }));

export const messageFile = (lines: DiffLine[]): FileChange[] => (lines.length > 0 ? [{ path: "Message", status: "changed", lines }] : []);

export const detailOf = ({ sha, subject }: CommitFacts, files: FileChange[]): Detail => ({ card: sha, title: subject, files });
