import type { ChangeFacts, CommitFacts, DiffLine, FileChange } from "./types";
import { diffParts } from "./words";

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

const sum = (numbers: number[]): number => numbers.reduce((total, number) => total + number, 0);

const pathsOf = (files: FileChange[]): Set<string> => new Set(files.map(({ path }) => path));

type Match = (a: CommitFacts, b: CommitFacts) => boolean;

const hasSameOrigin: Match = (a, b) => a.author === b.author && a.authoredAt === b.authoredAt;
const isExact: Match = (a, b) => a.subject === b.subject && hasSameOrigin(a, b);

function hasSameWork(a: CommitFacts, b: CommitFacts): boolean {
  const paths = pathsOf(b.files);
  const isEmpty = a.files.length + paths.size === 0;
  return hasSameOrigin(a, b) && (isEmpty || a.files.some(({ path }) => paths.has(path)));
}

const isCopy: Match = (a, b) => isExact(a, b) && hasSameWork(a, b);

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

const pairAll = (old: CommitFacts[], now: CommitFacts[]): Unmatched => pairUp(pairUp(pairUp({ pairs: [], old, now }, isCopy), isExact), hasSameWork);

function pairTips({ pairs, old, now }: Unmatched): Unmatched {
  const [oldTip, ...olds] = old;
  const [nowTip, ...nows] = now;
  return oldTip && nowTip ? { pairs: [...pairs, { old: oldTip, now: nowTip }], old: olds, now: nows } : { pairs, old, now };
}

const editsOf = ({ lines }: FileChange): string[] => lines.filter(({ mark }) => mark !== " ").map(({ mark, text }) => mark + text);

function countLines({ files }: CommitFacts): Map<string, number> {
  const counts = new Map<string, number>();
  for (const file of files) {
    for (const edit of editsOf(file)) {
      const name = `${edit}\n${file.path}`;
      if (edit.slice(1).trim() !== "") counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return counts;
}

function evidence(commit: CommitFacts, { old, now }: Pair): number {
  const [before, after] = [countLines(old), countLines(now)];
  const gained = (name: string): number => Math.max(0, (after.get(name) ?? 0) - (before.get(name) ?? 0));
  const lost = (name: string): number => Math.max(0, (before.get(name) ?? 0) - (after.get(name) ?? 0));
  const lines = [...countLines(commit)];
  if (lines.length > 0) {
    const found = lines.map(([name, count]) => Math.min(count, gained(name) + (name.startsWith("-") ? lost(`+${name.slice(1)}`) : 0)));
    return sum(found) / sum(lines.map(([, count]) => count));
  }
  const known = pathsOf(old.files);
  return [...pathsOf(commit.files)].some((path) => pathsOf(now.files).has(path) && !known.has(path)) ? 1 : 0;
}

function foldOf(commit: CommitFacts, pairs: Pair[]): Fold | null {
  const [best] = pairs.map((into) => ({ into, score: evidence(commit, into) })).toSorted((a, b) => b.score - a.score);
  return best && best.score >= ENOUGH_EVIDENCE ? { commit, into: best.into } : null;
}

export function withoutReplaced(before: CommitFacts[], upstream: CommitFacts[]): CommitFacts[] {
  return pairAll(before, upstream).old;
}

export function matchRewrite({ before, after, summary }: ChangeFacts): Rewrite {
  const close = pairAll(before, after);
  const { pairs, old, now } = summary.kind === "amend" ? pairTips(close) : close;
  const folds = old.map((commit) => foldOf(commit, pairs)).filter((fold) => fold !== null);
  return { pairs, folds, dropped: old.filter((commit) => folds.every((fold) => fold.commit !== commit)), added: now };
}

function editedLine({ mark, text }: DiffLine): DiffLine {
  const isAdded = text.startsWith("+") === (mark === "+");
  return { mark: isAdded ? "+" : "-", text: text.slice(1) };
}

const editsIn = ({ files }: CommitFacts, path: string): string[] => files.filter((file) => file.path === path).flatMap((file) => editsOf(file));

export function editsBetween({ old, now }: Pair): FileChange[] {
  return [...pathsOf([...old.files, ...now.files])].flatMap((path) => {
    const lines = diffParts(editsIn(old, path), editsIn(now, path)).filter(({ mark }) => mark !== " ").map((line) => editedLine(line));
    return lines.length === 0 ? [] : { path, status: "changed", lines };
  });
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
