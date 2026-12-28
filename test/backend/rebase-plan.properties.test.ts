import { assert, constant, constantFrom, property, record, shuffledSubarray, string, tuple, uniqueArray } from "fast-check";
import { expect, it } from "vitest";
import { planRebase, type RebaseAction } from "../../src/main/rebase-plan";

const action = constantFrom<RebaseAction>("pick", "reword", "drop");

const reordered = uniqueArray(string(), { minLength: 1 }).chain((branch) =>
  record({
    branch: constant(branch),
    newestFirst: shuffledSubarray(branch, { minLength: branch.length }).chain((shas) =>
      tuple(...shas.map((sha) => record({ sha: constant(sha), action }))),
    ),
  }),
);

it("keeps every commit of the branch in the chosen order", async () => {
  await assert(
    property(reordered, ({ branch, newestFirst }) => {
      expect(planRebase(branch, newestFirst)).toEqual({ kind: "run", oldestFirst: newestFirst.toReversed() });
    }),
  );
});
