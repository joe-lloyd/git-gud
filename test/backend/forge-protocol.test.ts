import { expect, it } from "vitest";
import { countLines, isForgeMethod, parseBotComment, rollupChecks, splitUnifiedDiff, truncatePatch, unquotePath, type StatusCheck } from "@gitgud/peer-protocol";
import { DIFF, JEV_BODY } from "./fixtures/forge";

const check = (context: string, state: StatusCheck["state"]): StatusCheck => ({ context, state, description: "" });
const BOTS = new Set(["jev/base-review"]);

it("splits a git diff per file: modified, renamed (spaces), binary, deleted, quoted unicode", () => {
  const slices = splitUnifiedDiff(DIFF);
  expect(slices.map((slice) => [slice.path, slice.status, slice.binary, slice.add, slice.del])).toEqual([
    ["src/app.ts", "modified", false, 2, 1],
    ["new name.md", "renamed", false, 1, 1],
    ["logo.png", "added", true, 0, 0],
    ["gone.txt", "deleted", false, 0, 2],
    ["café.txt", "added", false, 1, 0],
  ]);
  expect(slices[0]?.patch.startsWith("diff --git a/src/app.ts")).toBe(true);
  expect(slices[1]?.previous).toBe("old name.md");
  expect(slices[1]?.patch).toContain("--- a heading rule");
  expect(splitUnifiedDiff("")).toEqual([]);
});

it.each([
  [String.raw`"a/caf\303\251.txt"`, "a/café.txt"],
  [String.raw`"\b\f\v\a\r\n\there"`, "\b\f\v\u{7}\r\n\there"],
  ["plain/path.ts", "plain/path.ts"],
  ['say "hi"', 'say "hi"'],
  ['"a" b', '"a" b'],
  ['"', '"'],
])("reads the git path %s", (quoted, path) => {
  expect(unquotePath(quoted)).toBe(path);
});

it("rolls up belt checks without bot contexts", () => {
  expect(rollupChecks([check("build", "success"), check("jev/base-review", "warning")], BOTS)).toBe("success");
  expect(rollupChecks([check("build", "success"), check("test", "pending")], BOTS)).toBe("pending");
  expect(rollupChecks([check("build", "failure"), check("test", "pending")], BOTS)).toBe("failure");
  expect(rollupChecks([check("jev/base-review", "success")], BOTS)).toBe("none");
  expect(rollupChecks([check("lint", "skipped"), check("build", "success")], BOTS)).toBe("success");
  expect(rollupChecks([check("build", "pending"), check("test", "error")])).toBe("failure");
  expect(rollupChecks([check("build", "success"), check("test", "warning")])).toBe("warning");
});

it("lifts headline and review focus out of the JEV comment", () => {
  expect(parseBotComment(JEV_BODY)).toEqual({
    headline: "JEV leans changes required 61% · merge 39%",
    focus: ["Inspect `src/app.ts` first. JEV selected it at 72%.", "correctness risk: moderate 40%; non-ideal probability 52%"],
  });
});

it.each([
  ["plain text", "just text", { headline: undefined, focus: [] }],
  ["Windows line ends", "## JEV\r\nleans merge\r\n### Review focus\r\n- one\r\n- two", { headline: "leans merge", focus: ["one", "two"] }],
  ["indented lines", "  ## JEV\n  leans merge\n  ### Review focus\n  - one", { headline: "leans merge", focus: ["one"] }],
  ["bullets before the focus section", "- stray\n## JEV\nleans merge", { headline: "leans merge", focus: [] }],
  ["notes and tables before the headline", "## JEV\n<!-- id -->\n| a | b\n# Big\nC# leans merge", { headline: "C# leans merge", focus: [] }],
  ["no title", "### Section\nsome text", { headline: undefined, focus: [] }],
  ["a note between bullets", "## JEV\n##   Review focus\n-   one\n<!-- id -->\n* two", { headline: undefined, focus: ["one", "two"] }],
  ["text after the bullets", "## JEV\nleans merge\n## Review focus\n- one\nwait - what\n- late", { headline: "leans merge", focus: ["one"] }],
  ["a heading that only mentions the section", "## JEV\n# ## review focus\n- one", { headline: "- one", focus: [] }],
])("reads a bot comment with %s", (_case, body, comment) => {
  expect(parseBotComment(body)).toEqual(comment);
});

it.each([
  ["aaaa\nbbbb\ncccc", 11, "aaaa\nbbbb"],
  ["oneverylongline", 3, "one"],
  ["\nlongline", 3, "\nlo"],
])("cuts %j to %i characters, at a line end when there is one", (patch, limit, cut) => {
  expect(truncatePatch(patch, limit)).toEqual({ patch: cut, truncated: true });
});

it("leaves a patch alone that is exactly as long as the limit", () => {
  expect(truncatePatch("abc", 3)).toEqual({ patch: "abc", truncated: false });
});

it("counts no lines in an empty patch", () => {
  expect(countLines("")).toBe(0);
});

it("knows which calls are for the forge", () => {
  expect(isForgeMethod("__forgeListPulls")).toBe(true);
  expect(isForgeMethod("getLog")).toBe(false);
});
