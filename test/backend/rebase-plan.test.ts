import { expect, it } from "vitest";
import { planRebase, type RebaseAction, type RebasePlan, type RebaseStep } from "../../src/main/rebase-plan";

interface Row {
  name: string;
  branch: string[];
  newestFirst: RebaseStep[];
  plan: RebasePlan;
}

const step = (sha: string, action: RebaseAction = "pick"): RebaseStep => ({ sha, action });

it.each<Row>([
  { name: "nothing to do", branch: [], newestFirst: [], plan: { kind: "refuse", reason: "empty" } },
  { name: "a commit made since", branch: ["c", "b"], newestFirst: [step("b"), step("a")], plan: { kind: "refuse", reason: "stale" } },
  { name: "a commit too many", branch: ["b"], newestFirst: [step("b"), step("a")], plan: { kind: "refuse", reason: "stale" } },
  { name: "a commit listed twice", branch: ["b", "a"], newestFirst: [step("b"), step("b")], plan: { kind: "refuse", reason: "stale" } },
  { name: "a squash with nothing below", branch: ["a"], newestFirst: [step("a", "squash")], plan: { kind: "refuse", reason: "squashes-oldest" } },
  {
    name: "a fixup above only drops",
    branch: ["b", "a"],
    newestFirst: [step("b", "fixup"), step("a", "drop")],
    plan: { kind: "refuse", reason: "squashes-oldest" },
  },
  {
    name: "a squash above a kept commit",
    branch: ["b", "a"],
    newestFirst: [step("b", "squash"), step("a")],
    plan: { kind: "run", oldestFirst: [step("a"), step("b", "squash")] },
  },
  {
    name: "only drops",
    branch: ["b", "a"],
    newestFirst: [step("b", "drop"), step("a", "drop")],
    plan: { kind: "run", oldestFirst: [step("a", "drop"), step("b", "drop")] },
  },
])("plans $name", ({ branch, newestFirst, plan }) => {
  expect(planRebase(branch, newestFirst)).toEqual(plan);
});
