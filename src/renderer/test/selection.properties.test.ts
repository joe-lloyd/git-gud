import { expect, it } from "vitest";
import { assert, constant, constantFrom, property, record, uniqueArray, uuid } from "fast-check";
import { isContiguous, rangeBetween } from "../lib/selection";

const clicked = uniqueArray(uuid(), { minLength: 1, maxLength: 12 }).chain((order) =>
  record({ order: constant(order), anchor: constantFrom(...order), target: constantFrom(...order) }),
);

it("selects an unbroken run between any two commits, whichever was clicked first", async () => {
  await assert(
    property(clicked, ({ order, anchor, target }) => {
      const range = rangeBetween(order, anchor, target);
      expect(range).toEqual(rangeBetween(order, target, anchor));
      expect(range).toHaveLength(Math.abs(order.indexOf(anchor) - order.indexOf(target)) + 1);
      expect(isContiguous(order, range)).toBe(true);
    }),
  );
});
