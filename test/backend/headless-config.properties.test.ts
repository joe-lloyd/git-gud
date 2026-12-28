import { expect, it } from "vitest";
import { array, assert, constantFrom, property, string } from "fast-check";
import { parseConfig } from "../../src/headless/config";

it("reads any list as written, around comments and trailing commas", async () => {
  const entry = string({ unit: constantFrom("a", ",", "]", "}", " ", "/", "*", '"', "\\") });
  const comment = constantFrom("// note, ]\n", "/* note, ] */", "");
  await assert(
    property(array(entry), comment, (allowPeerIds, note) => {
      const entries = allowPeerIds.map((id) => `${JSON.stringify(id)},${note}`).join(" ");
      expect(parseConfig(`${note}{ "allowPeerIds": [${entries}], }`).allowPeerIds).toEqual(allowPeerIds);
    }),
  );
});
