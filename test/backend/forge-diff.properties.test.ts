import { expect, it } from "vitest";
import { array, assert, integer, property, record, string, uniqueArray, type Arbitrary } from "fast-check";
import { countLines, splitUnifiedDiff, truncatePatch, unquotePath } from "@gitgud/peer-protocol";

const NAMED_ESCAPES = new Map([
  ["\n", String.raw`\n`],
  ["\t", String.raw`\t`],
  ["\r", String.raw`\r`],
  ['"', String.raw`\"`],
  ["\\", String.raw`\\`],
]);

function octalBytes(character: string): string {
  return Array.from(new TextEncoder().encode(character), (byte) => `\\${byte.toString(8).padStart(3, "0")}`).join("");
}

function quotedLikeGit(path: string): string {
  const quoted = Array.from(path, (character) => {
    const printable = /^[ -~]$/.test(character) ? character : octalBytes(character);
    return NAMED_ESCAPES.get(character) ?? printable;
  });
  return `"${quoted.join("")}"`;
}

interface FileChange {
  path: string;
  removed: string[];
  added: string[];
  context: string[];
}

const contentLine = string({ unit: "grapheme-ascii", maxLength: 12 });
const changedLines = array(contentLine, { minLength: 1, maxLength: 4 });
const fileChange: Arbitrary<FileChange> = record({
  path: string({ unit: "grapheme", minLength: 1, maxLength: 12 }),
  removed: changedLines,
  added: changedLines,
  context: array(contentLine, { maxLength: 3 }),
});
const fileChanges = uniqueArray(fileChange, { selector: ({ path }) => path, minLength: 1, maxLength: 5 });

function patchFor({ path, removed, added, context }: FileChange): string {
  return [
    `diff --git ${quotedLikeGit(`a/${path}`)} ${quotedLikeGit(`b/${path}`)}`,
    "index 1111111..2222222 100644",
    `--- ${quotedLikeGit(`a/${path}`)}`,
    `+++ ${quotedLikeGit(`b/${path}`)}`,
    `@@ -1,${String(context.length + removed.length)} +1,${String(context.length + added.length)} @@`,
    ...context.map((line) => ` ${line}`),
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
  ].join("\n");
}

const sliceFor = (change: FileChange) => ({
  path: change.path,
  status: "modified",
  binary: false,
  add: change.added.length,
  del: change.removed.length,
  patch: patchFor(change),
});

it("reads back any path git quoted", async () => {
  await assert(
    property(string({ unit: "binary" }), (path) => {
      expect(unquotePath(quotedLikeGit(path))).toBe(path);
    }),
  );
});

it("gives every changed file its own patch, path and line counts, and loses nothing", async () => {
  await assert(
    property(fileChanges, (changes) => {
      const diff = changes.map((change) => patchFor(change)).join("\n");
      expect(splitUnifiedDiff(`${diff}\n`)).toEqual(changes.map((change) => sliceFor(change)));
    }),
  );
});

it("cuts any long patch to whole lines from its start, within the limit", async () => {
  await assert(
    property(array(contentLine, { maxLength: 20 }), integer({ min: 13, max: 80 }), (lines, limit) => {
      const patch = lines.join("\n");
      const cut = truncatePatch(patch, limit);
      expect(cut.truncated).toBe(patch.length > limit);
      expect(cut.patch.length).toBeLessThanOrEqual(limit);
      expect(lines.slice(0, countLines(cut.patch)).join("\n")).toBe(cut.patch);
    }),
  );
});
