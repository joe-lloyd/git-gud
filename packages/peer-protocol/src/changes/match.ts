import type { ChangeFacts, CommitFacts, DiffLine, FileChange } from "./types";

export interface Pair {
  old: CommitFacts;
  now: CommitFacts;
}

export interface Fold {
  commit: CommitFacts;
  into: Pair;
}

export interface Rewrite {
  pairs: Pair[];
  folds: Fold[];
  dropped: CommitFacts[];
  added: CommitFacts[];
}

interface Unmatched {
  pairs: Pair[];
  old: CommitFacts[];
  now: CommitFacts[];
}

const ENOUGH_EVIDENCE = 0.5;

const pathsOf = (files: FileChange[]): Set<string> => new Set(files.map(({ path }) => path));

type Match = (a: CommitFacts, b: CommitFacts) => boolean;

const hasSameOrigin: Match = (a, b) => a.author === b.author && a.authoredAt === b.authoredAt;
const isExact: Match = (a, b) => a.subject === b.subject && hasSameOrigin(a, b);

function hasSameWork(a: CommitFacts, b: CommitFacts): boolean {
  const paths = pathsOf(b.files);
  const isEmpty = a.files.length + paths.size === 0;
  return hasSameOrigin(a, b) && (isEmpty || a.files.some(({ path }) => paths.has(path)));
}

function pairUp({ pairs, old, now }: Unmatched, isMatch: Match): Unmatched {
  const waiting = [...now];
  const found: Pair[] = [];
  const left = old.toReversed().filter((commit) => {
    const index = waiting.findLastIndex((candidate) => isMatch(candidate, commit));
    const match = waiting[index];
    if (!match) return true;
    waiting.splice(index, 1);
    found.push({ old: commit, now: match });
    return false;
  });
  return { pairs: [...pairs, ...found], old: left.toReversed(), now: waiting };
}

function pairTips({ pairs, old, now }: Unmatched): Unmatched {
  const [oldTip, ...olds] = old;
  const [nowTip, ...nows] = now;
  return oldTip && nowTip ? { pairs: [...pairs, { old: oldTip, now: nowTip }], old: olds, now: nows } : { pairs, old, now };
}

const nameOf = (path: string, { mark, text }: DiffLine): string => `${mark}${path}\n${text}`;

const changedLines = ({ files }: CommitFacts): Set<string> =>
  new Set(files.flatMap(({ path, lines }) => lines.filter(({ mark, text }) => mark !== " " && text.trim() !== "").map((line) => nameOf(path, line))));

function evidence(commit: CommitFacts, { old, now }: Pair): number {
  const [before, after] = [changedLines(old), changedLines(now)];
  const isNew = (line: string): boolean => after.has(line) && !before.has(line);
  const isGone = (line: string): boolean => line.startsWith("-") && before.has(`+${line.slice(1)}`) && !after.has(`+${line.slice(1)}`);
  const lines = [...changedLines(commit)];
  if (lines.length > 0) return lines.filter((line) => isNew(line) || isGone(line)).length / lines.length;
  const known = pathsOf(old.files);
  return [...pathsOf(commit.files)].some((path) => pathsOf(now.files).has(path) && !known.has(path)) ? 1 : 0;
}

function foldOf(commit: CommitFacts, pairs: Pair[]): Fold | null {
  const [best] = pairs.map((into) => ({ into, score: evidence(commit, into) })).toSorted((a, b) => b.score - a.score);
  return best && best.score >= ENOUGH_EVIDENCE ? { commit, into: best.into } : null;
}

export function withoutReplaced(before: CommitFacts[], upstream: CommitFacts[]): CommitFacts[] {
  return pairUp(pairUp({ pairs: [], old: before, now: upstream }, isExact), hasSameWork).old;
}

export function matchRewrite({ before, after, summary }: ChangeFacts): Rewrite {
  const close = pairUp(pairUp({ pairs: [], old: before, now: after }, isExact), hasSameWork);
  const { pairs, old, now } = summary.kind === "amend" ? pairTips(close) : close;
  const folds = old.map((commit) => foldOf(commit, pairs)).filter((fold) => fold !== null);
  return { pairs, folds, dropped: old.filter((commit) => folds.every((fold) => fold.commit !== commit)), added: now };
}

function editedFile(path: string, old: Set<string>, now: Set<string>): FileChange {
  const own = (lines: Set<string>, others: Set<string>): string[] =>
    [...lines].filter((line) => line.slice(1).startsWith(`${path}\n`) && !others.has(line));
  const flip = (line: string): DiffLine => ({ mark: line.startsWith("+") ? "-" : "+", text: line.slice(path.length + 2) });
  const keep = (line: string): DiffLine => ({ mark: line.startsWith("+") ? "+" : "-", text: line.slice(path.length + 2) });
  const lines = [...own(old, now).map((line) => flip(line)), ...own(now, old).map((line) => keep(line))];
  return { path, status: "changed", lines: [...lines.filter(({ mark }) => mark === "-"), ...lines.filter(({ mark }) => mark === "+")] };
}

export function editsBetween({ old, now }: Pair): FileChange[] {
  const [before, after] = [changedLines(old), changedLines(now)];
  const paths = new Set([...old.files, ...now.files].map(({ path }) => path));
  return [...paths].map((path) => editedFile(path, before, after)).filter(({ lines }) => lines.length > 0);
}

export function movedIds(old: string[], now: string[]): string[] {
  const places = now.map((id) => old.indexOf(id));
  const chains: number[][] = [];
  for (const [index, place] of places.entries()) {
    const previous = chains.filter((chain) => (places[chain.at(-1) ?? 0] ?? 0) < place).toSorted((a, b) => b.length - a.length);
    chains.push([...(previous[0] ?? []), index]);
  }
  const [longest = []] = chains.toSorted((a, b) => b.length - a.length);
  return now.filter((_, index) => !longest.includes(index));
}
