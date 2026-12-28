export type RebaseAction = "pick" | "reword" | "squash" | "fixup" | "drop";

export interface RebaseStep {
  sha: string;
  action: RebaseAction;
  message?: string;
}

export type RebaseRefusal = "empty" | "stale" | "squashes-oldest";

export type RebasePlan = { kind: "run"; oldestFirst: RebaseStep[] } | { kind: "refuse"; reason: RebaseRefusal };

function commitsOf(steps: readonly RebaseStep[]): string[] {
  //@ verify
  return steps.map((step) => step.sha);
}

function hasEveryCommit(branch: readonly string[], shas: readonly string[]): boolean {
  //@ verify
  //@ requires forall(i: nat, j: nat, i < j && j < branch.length ==> branch[i] !== branch[j])
  //@ ensures \result === perm(shas, branch)
  return shas.length === branch.length && branch.every((sha) => shas.includes(sha));
}

function hasNothingToSquashInto(oldestFirst: readonly RebaseStep[]): boolean {
  //@ verify
  //@ ensures \result === exists(i: nat, i < oldestFirst.length && (oldestFirst[i].action === "squash" || oldestFirst[i].action === "fixup") && forall(j: nat, j < i ==> oldestFirst[j].action === "drop"))
  const firstKept = oldestFirst.find((step) => step.action !== "drop");
  return firstKept?.action === "squash" || firstKept?.action === "fixup";
}

export function planRebase(branch: readonly string[], newestFirst: readonly RebaseStep[]): RebasePlan {
  //@ verify
  //@ requires forall(i: nat, j: nat, i < j && j < branch.length ==> branch[i] !== branch[j])
  //@ ensures \result.kind === "run" ==> perm(commitsOf(\result.oldestFirst), branch)
  //@ ensures \result.kind === "run" ==> \result.oldestFirst.length === newestFirst.length
  //@ ensures \result.kind === "run" ==> forall(i: nat, i < newestFirst.length ==> \result.oldestFirst[i] === newestFirst[newestFirst.length - 1 - i])
  //@ ensures \result.kind === "run" ==> !hasNothingToSquashInto(\result.oldestFirst)
  //@ ensures \result.kind === "refuse" && \result.reason === "empty" ==> newestFirst.length === 0
  //@ ensures \result.kind === "refuse" && \result.reason === "stale" ==> !perm(commitsOf(newestFirst), branch)
  //@ ensures \result.kind === "refuse" && \result.reason === "squashes-oldest" ==> exists(i: nat, i < newestFirst.length && (newestFirst[i].action === "squash" || newestFirst[i].action === "fixup") && forall(j: nat, i < j && j < newestFirst.length ==> newestFirst[j].action === "drop"))
  if (newestFirst.length === 0) return { kind: "refuse", reason: "empty" };
  if (!hasEveryCommit(branch, commitsOf(newestFirst))) return { kind: "refuse", reason: "stale" };
  const oldestFirst: RebaseStep[] = [];
  for (const step of newestFirst) {
    //@ invariant oldestFirst.length === _step_idx
    //@ invariant forall(i: nat, i < oldestFirst.length ==> oldestFirst[i] === newestFirst[oldestFirst.length - 1 - i])
    oldestFirst.unshift(step);
  }
  if (hasNothingToSquashInto(oldestFirst)) return { kind: "refuse", reason: "squashes-oldest" };
  return { kind: "run", oldestFirst };
}
