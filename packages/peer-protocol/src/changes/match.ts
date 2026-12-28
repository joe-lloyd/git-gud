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

interface ChangedLine extends DiffLine {
  path: string;
}

function changedLines({ files }: CommitFacts): Map<string, ChangedLine> {
  const lines = new Map<string, ChangedLine>();
  for (const { path, lines: all } of files) {
    for (const { mark, text } of all) {
      if (mark === " ") continue;
      let copy = 1;
      const nameOf = (): string => `${mark}${path}\n${text}\n${String(copy)}`;
      while (lines.has(nameOf())) copy += 1;
      lines.set(nameOf(), { path, mark, text });
    }
  }
  return lines;
}

function evidence(commit: CommitFacts, { old, now }: Pair): number {
  const [before, after] = [changedLines(old), changedLines(now)];
  const isNew = (line: string): boolean => after.has(line) && !before.has(line);
  const isGone = (line: string): boolean => line.startsWith("-") && before.has(`+${line.slice(1)}`) && !after.has(`+${line.slice(1)}`);
  const lines = [...changedLines(commit)].filter(([, { text }]) => text.trim() !== "").map(([name]) => name);
  if (lines.length > 0) return lines.filter((line) => isNew(line) || isGone(line)).length / lines.length;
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

function editsBetweenLines(old: Map<string, ChangedLine>, now: Map<string, ChangedLine>): ChangedLine[] {
  const own = (lines: Map<string, ChangedLine>, others: Map<string, ChangedLine>): ChangedLine[] => [...lines].filter(([name]) => !others.has(name)).map(([, line]) => line);
  const undone = own(old, now).map((line): ChangedLine => ({ ...line, mark: line.mark === "+" ? "-" : "+" }));
  return [...undone, ...own(now, old)].toSorted((a, b) => Number(a.mark === "+") - Number(b.mark === "+"));
}

export function editsBetween({ old, now }: Pair): FileChange[] {
  const edits = editsBetweenLines(changedLines(old), changedLines(now));
  return [...new Set(edits.map(({ path }) => path))].map((path) => ({
    path,
    status: "changed",
    lines: edits.filter((line) => line.path === path).map(({ mark, text }) => ({ mark, text })),
  }));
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
