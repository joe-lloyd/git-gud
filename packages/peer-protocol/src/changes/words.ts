import type { DiffLine, DiffMark } from "./types";

type CommonFrom = (left: number, right: number) => number;

function commonLengths(old: string[], now: string[]): CommonFrom {
  const width = now.length + 1;
  const table = new Uint32Array((old.length + 1) * width);
  const from: CommonFrom = (left, right) => table[left * width + right] ?? 0;
  const longest: CommonFrom = (left, right) =>
    old[left] === now[right] ? from(left + 1, right + 1) + 1 : Math.max(from(left + 1, right), from(left, right + 1));
  for (let left = old.length - 1; left >= 0; left -= 1) {
    for (let right = now.length - 1; right >= 0; right -= 1) table[left * width + right] = longest(left, right);
  }
  return from;
}

function pieces(old: string[], now: string[]): DiffLine[] {
  const common = commonLengths(old, now);
  const out: DiffLine[] = [];
  let left = 0;
  for (const [right, text] of now.entries()) {
    const isKept = (index: number): boolean => old[index] === text && common(index, right) === common(left, right);
    const match = old.findIndex((_, index) => index >= left && isKept(index));
    if (match === -1) {
      out.push({ mark: "+", text });
      continue;
    }
    out.push(...old.slice(left, match).map((gone): DiffLine => ({ mark: "-", text: gone })), { mark: " ", text });
    left = match + 1;
  }
  return [...out, ...old.slice(left).map((gone): DiffLine => ({ mark: "-", text: gone }))];
}

const ORDER: Record<DiffMark, number> = { " ": 0, "-": 1, "+": 2 };

function runsOf(parts: DiffLine[]): DiffLine[][] {
  const runs: DiffLine[][] = [];
  for (const part of parts) {
    const run = runs.at(-1);
    if (run && (run[0]?.mark === " ") === (part.mark === " ")) run.push(part);
    else runs.push([part]);
  }
  return runs.map((run) => run.toSorted((a, b) => ORDER[a.mark] - ORDER[b.mark]));
}

function joinWords(words: DiffLine[]): DiffLine[] {
  return runsOf(words).flatMap((run) => {
    const marks = [...new Set(run.map(({ mark }) => mark))];
    return marks.map((mark) => ({ mark, text: `${run.filter((word) => word.mark === mark).map(({ text }) => text).join(" ")} ` }));
  });
}

export function diffWords(old: string, now: string): DiffLine[] {
  const before = old.split(/\s+/).filter(Boolean);
  const after = now.split(/\s+/).filter(Boolean);
  const words = pieces(before, after);
  const shared = words.filter(({ mark }) => mark === " ").length;
  if (shared * 3 < Math.min(before.length, after.length)) return [{ mark: "-", text: old }, { mark: "+", text: now }];
  return joinWords(words);
}

export const diffParts = (old: string[], now: string[]): DiffLine[] => runsOf(pieces(old, now)).flat();

const linesOf = (text: string): string[] => (text === "" ? [] : text.split("\n"));

export const diffLines = (old: string, now: string): DiffLine[] => diffParts(linesOf(old), linesOf(now));
