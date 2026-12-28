import { expect, it } from "vitest";
import {
  parseBotVerdict,
  parseFileDiff,
  parseForgeInfo,
  parsePullCommits,
  parsePullDetail,
  parsePullFile,
  parsePullFileList,
  parsePullList,
  parsePullSummary,
  parseStatusCheck,
} from "@gitgud/peer-protocol";

const check = { context: "build", state: "success", description: "ok", url: "https://ci/1" };
const verdict = { name: "JEV", state: "warning", description: "", url: "https://j", headline: "leans merge", body: "b", context: "jev", focus: ["one"] };
const summary = {
  forge: "home",
  repo: "joe/app",
  title: "t",
  author: "joe",
  createdAt: "c",
  updatedAt: "u",
  headSha: "aaa",
  base: "main",
  head: "feat",
  url: "https://g",
  number: 1,
  add: 1,
  del: 2,
  files: 3,
  comments: 4,
  draft: false,
  needsReview: true,
  checks: "success",
  bots: [verdict],
};
const review = { user: "joe", state: "APPROVED", submittedAt: "s", commitId: "aaa", body: "", stale: false };
const detail = { ...summary, body: "text", mergeable: true, me: "joe", statuses: [check], reviews: [review] };
const file = { path: "a.ts", previous: "b.ts", status: "modified", add: 1, del: 1, lines: 9, binary: false, patchHash: "h" };
const forge = { id: "home", kind: "forgejo", url: "https://g", user: "joe", error: "e" };

const WRONG_FOR: Record<string, unknown[]> = { string: [7], number: ["7", Number.NaN], boolean: ["yes"] };

function brokenVersions(value: unknown): unknown[] {
  if (Array.isArray(value)) return [7, ...value.flatMap((item: unknown) => brokenVersions(item)).map((broken) => [broken])];
  if (typeof value !== "object" || value === null) return WRONG_FOR[typeof value] ?? [];
  const fields = Object.entries(value).flatMap(([key, field]) => brokenVersions(field).map((broken) => ({ ...value, [key]: broken })));
  return [null, 7, [], ...fields];
}

const without = (value: object, ...names: string[]) => Object.fromEntries(Object.entries(value).filter(([name]) => !names.includes(name)));

it.each([
  ["check", parseStatusCheck, check],
  ["bot verdict", parseBotVerdict, verdict],
  ["pull request", parsePullSummary, summary],
  ["list of pull requests", parsePullList, { pulls: [summary], errors: [{ forge: "home", error: "down" }] }],
  ["pull request in full", parsePullDetail, detail],
  ["changed file", parsePullFile, file],
  ["list of changed files", parsePullFileList, { headSha: "aaa", files: [file] }],
  ["file diff", parseFileDiff, { path: "a", headSha: "b", patch: "", truncated: false, binary: false, lines: 0 }],
  ["list of commits", parsePullCommits, [{ sha: "aaa", subject: "s", author: "joe", date: "d" }]],
  ["list of forges", parseForgeInfo, { forges: [forge] }],
])("reads a %s, and refuses it when any one field has the wrong type", (_name, read, sample) => {
  expect(read(sample)).toEqual(sample);
  expect(brokenVersions(sample).filter((broken) => read(broken) !== null)).toEqual([]);
});

it.each([
  { name: "check", read: parseStatusCheck, sample: check, field: "state", known: ["pending", "success", "error", "failure", "warning", "skipped"], unknown: "none" },
  { name: "bot verdict", read: parseBotVerdict, sample: verdict, field: "state", known: ["pending", "success", "error", "failure", "warning", "skipped", "none"], unknown: "maybe" },
  { name: "pull request", read: parsePullSummary, sample: summary, field: "checks", known: ["success", "pending", "warning", "failure", "none"], unknown: "skipped" },
  { name: "changed file", read: parsePullFile, sample: file, field: "status", known: ["added", "modified", "deleted", "renamed", "copied"], unknown: "moved" },
])("knows every state of a $name and no other", ({ read, sample, field, known, unknown }) => {
  expect(known.filter((state) => read({ ...sample, [field]: state }) === null)).toEqual([]);
  expect(read({ ...sample, [field]: unknown })).toBeNull();
});

it.each([
  ["check without a link", parseStatusCheck, without(check, "url")],
  ["bot verdict without a comment", parseBotVerdict, without(verdict, "url", "headline", "body", "context", "focus")],
  ["file that was not renamed", parsePullFile, without(file, "previous")],
  ["pull request the forge has not checked yet", parsePullDetail, { ...detail, mergeable: null, me: null }],
  ["forge that does not know the user", parseForgeInfo, { forges: [{ ...without(forge, "error"), user: null }] }],
])("reads a %s", (_name, read, sample) => {
  expect(read(sample)).toEqual(sample);
});
