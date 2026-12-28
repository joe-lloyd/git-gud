export type RebaseAction = "pick" | "reword" | "squash" | "fixup" | "drop";

export interface RebaseStep {
  sha: string;
  action: RebaseAction;
  message?: string;
}

export type RebaseRefusal = "empty" | "stale" | "squashes-oldest";

export type RebasePlan = { kind: "run"; oldestFirst: RebaseStep[] } | { kind: "refuse"; reason: RebaseRefusal };

function commitsOf(steps: readonly RebaseStep[]): string[] {
  return steps.map((step) => step.sha);
}

function hasEveryCommit(branch: readonly string[], shas: readonly string[]): boolean {
  return shas.length === branch.length && branch.every((sha) => shas.includes(sha));
}

function hasNothingToSquashInto(oldestFirst: readonly RebaseStep[]): boolean {
  const firstKept = oldestFirst.find((step) => step.action !== "drop");
  return firstKept?.action === "squash" || firstKept?.action === "fixup";
}

export function planRebase(branch: readonly string[], newestFirst: readonly RebaseStep[]): RebasePlan {
  if (newestFirst.length === 0) return { kind: "refuse", reason: "empty" };
  if (!hasEveryCommit(branch, commitsOf(newestFirst))) return { kind: "refuse", reason: "stale" };
  const oldestFirst: RebaseStep[] = [];
  for (const step of newestFirst) {
    oldestFirst.unshift(step);
  }
  if (hasNothingToSquashInto(oldestFirst)) return { kind: "refuse", reason: "squashes-oldest" };
  return { kind: "run", oldestFirst };
}
