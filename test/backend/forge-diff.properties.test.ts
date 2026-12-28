import { expect, it } from "vitest";
import { array, assert, boolean, constantFrom, integer, oneof, property, record, string, tuple, uint8Array, uniqueArray, type Arbitrary } from "fast-check";
import { countLines, splitUnifiedDiff, truncatePatch, unquotePath, type DiffSlice } from "@gitgud/peer-protocol";

const NAMED_ESCAPES = new Map([
  ["\n", String.raw`\n`],
  ["\t", String.raw`\t`],
  ["\r", String.raw`\r`],
  ['"', String.raw`\"`],
  ["\\", String.raw`\\`],
]);

const octal = (byte: number) => `\\${byte.toString(8).padStart(3, "0")}`;
const octalBytes = (character: string) => Array.from(new TextEncoder().encode(character), (byte) => octal(byte)).join("");

function quotedLikeGit(path: string): string {
  const quoted = Array.from(path, (character) => {
    const printable = /^[ -~]$/.test(character) ? character : octalBytes(character);
    return NAMED_ESCAPES.get(character) ?? printable;
  });
  const quotedPath = `"${quoted.join("")}"`;
  return quotedPath === `"${path}"` ? path : quotedPath;
}

interface FileChange {
  kind: "added" | "binary" | "copied" | "deleted" | "mode" | "modified" | "patched binary" | "renamed";
  path: string;
  previous: string;
  hunks: string[][];
}

const contentLine = oneof(
  string({ unit: "grapheme-ascii", maxLength: 12 }),
  constantFrom("-- a/other", "++ b/other", "@@ -1 +1 @@", "see diff --git a/x b/x", "rename from x", String.raw`\ x`),
);
const hunkLine = tuple(constantFrom(" ", "+", "-"), contentLine, boolean()).map(([sign, content, endsFile]) =>
  endsFile ? [`${sign}${content}`, String.raw`\ No newline at end of file`] : [`${sign}${content}`],
);
const hunk = array(hunkLine, { minLength: 1, maxLength: 12 }).map((lines) => lines.flat());
const path = oneof(string({ unit: "grapheme", minLength: 1, maxLength: 10 }), constantFrom("a b/x", "b b/b b/b", 'say "hi"', "-", "a @@ b"));
const fileChange: Arbitrary<FileChange> = record({
  kind: constantFrom("added", "binary", "copied", "deleted", "mode", "modified", "patched binary", "renamed"),
  path,
  previous: path.map((name) => `was/${name}`),
  hunks: array(hunk, { minLength: 1, maxLength: 2 }),
});
const fileChanges = uniqueArray(fileChange, { selector: (change) => change.path, minLength: 1, maxLength: 5 });

const countSign = (lines: string[], signs: string) => lines.filter((line) => signs.includes(line.charAt(0))).length;
const range = (start: string, count: number) => (count === 1 ? start : `${start},${String(count)}`);
const hunkText = (lines: string[]) => [`@@ -${range("10", countSign(lines, " -"))} +${range("12", countSign(lines, " +"))} @@ function`, ...lines];

const KIND_LINES: Record<FileChange["kind"], (change: FileChange) => string[]> = {
  added: () => ["new file mode 100644"],
  binary: () => ["Binary files differ"],
  copied: ({ previous, path: to }) => [`copy from ${quotedLikeGit(previous)}`, `copy to ${quotedLikeGit(to)}`],
  deleted: () => ["deleted file mode 100644"],
  mode: () => ["old mode 100644", "new mode 100755"],
  modified: () => [],
  "patched binary": () => ["GIT binary patch"],
  renamed: ({ previous, path: to }) => [`rename from ${quotedLikeGit(previous)}`, `rename to ${quotedLikeGit(to)}`],
};

const STATUSES: Record<FileChange["kind"], DiffSlice["status"]> = {
  added: "added",
  binary: "modified",
  copied: "copied",
  deleted: "deleted",
  mode: "modified",
  modified: "modified",
  "patched binary": "modified",
  renamed: "renamed",
};

const hasText = ({ kind }: FileChange) => !["binary", "mode", "patched binary"].includes(kind);
const isMoved = ({ kind }: FileChange) => kind === "renamed" || kind === "copied";

function patchFor(change: FileChange): string {
  const before = isMoved(change) ? change.previous : change.path;
  return [
    `diff --git ${quotedLikeGit(`a/${before}`)} ${quotedLikeGit(`b/${change.path}`)}`,
    ...KIND_LINES[change.kind](change),
    "index 1111111..2222222 100644",
    ...(hasText(change) ? change.hunks.flatMap((lines) => hunkText(lines)) : []),
  ].join("\n");
}

function expectedSlice(change: FileChange): DiffSlice {
  const lines = hasText(change) ? change.hunks.flat() : [];
  return {
    path: change.path,
    status: STATUSES[change.kind],
    binary: change.kind.endsWith("binary"),
    add: countSign(lines, "+"),
    del: countSign(lines, "-"),
    patch: patchFor(change),
    ...(isMoved(change) && { previous: change.previous }),
  };
}

it("reads back any path git quoted", async () => {
  await assert(
    property(string({ unit: "binary" }), (name) => {
      expect(unquotePath(quotedLikeGit(name))).toBe(name);
      expect(unquotePath(`"${name.replaceAll(/["\\]/g, String.raw`\$&`)}"`)).toBe(name);
    }),
  );
});

it("keeps every byte of a path that is not UTF-8", async () => {
  const latin1 = uint8Array({ minLength: 1, max: 0xFF, min: 0xC0 });
  await assert(
    property(latin1, (bytes) => {
      expect(unquotePath(`"${Array.from(bytes, (byte) => octal(byte)).join("")}"`)).toBe(String.fromCodePoint(...bytes));
    }),
  );
});

it("gives every changed file its own patch, path and line counts, and loses nothing", async () => {
  await assert(
    property(fileChanges, constantFrom("\n", "\r\n"), (changes, lineEnd) => {
      const diff = changes.map((change) => `${patchFor(change)}\n`).join("");
      expect(splitUnifiedDiff(diff.split("\n").join(lineEnd))).toEqual(changes.map((change) => expectedSlice(change)));
    }),
  );
});

it("cuts any long patch to whole lines from its start, within the limit", async () => {
  await assert(
    property(array(contentLine, { maxLength: 20 }), integer({ min: 24, max: 80 }), (lines, limit) => {
      const patch = ["diff", ...lines].join("\n");
      const cut = truncatePatch(patch, limit);
      expect(cut.truncated).toBe(patch.length > limit);
      expect(cut.patch.length).toBeLessThanOrEqual(limit);
      expect(["diff", ...lines].slice(0, countLines(cut.patch)).join("\n")).toBe(cut.patch);
    }),
  );
});
