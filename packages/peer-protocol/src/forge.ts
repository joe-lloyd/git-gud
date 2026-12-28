// Forge (pull request) part of the peer protocol. A host with a forge
// configured (gitgud-headless `forges`) answers these host-level methods; the
// token stays on the host and only these normalised shapes cross the wire.
// Pure TypeScript like the rest of the package — the guards below are what
// the companion runs on every forge result instead of casting `unknown`.
//
//   __forgeInfo()                                  → ForgeInfo
//   __forgeListPulls({ forge? })                   → PullList
//   __forgeGetPull(PullRef)                        → PullDetail
//   __forgeListFiles(PullRef)                      → PullFileList
//   __forgeFileDiff(PullRef & { headSha, path })   → FileDiff   (code "stale" when the head moved)
//   __forgeListCommits(PullRef)                    → PullCommit[]

export const FORGE_FEATURE = "forge";

export const FORGE_READ_METHODS: ReadonlySet<string> = new Set([
  "__forgeInfo",
  "__forgeListPulls",
  "__forgeGetPull",
  "__forgeListFiles",
  "__forgeFileDiff",
  "__forgeListCommits",
]);

export function isForgeMethod(method: string): boolean {
  return method.startsWith("__forge");
}

// Per-file patches larger than this are cut at a line boundary and flagged.
export const FORGE_MAX_FILE_PATCH_CHARS = 300_000;

// ── Types ───────────────────────────────────────────────────────────────

export type StatusState = "pending" | "success" | "error" | "failure" | "warning" | "skipped";
// Belt rollup over every non-bot status context of a head.
export type ChecksRollup = "success" | "pending" | "warning" | "failure" | "none";

export type StatusCheck = { context: string; state: StatusState; description: string; url?: string };

// A review bot (JEV) — its commit status plus, on the detail view, the
// headline and review-focus bullets lifted from its comment.
export type BotVerdict = {
  name: string;
  // The status context this bot reports on (excluded from the belt rollup).
  context?: string;
  state: StatusState | "none";
  description: string;
  url?: string;
  headline?: string;
  focus?: string[];
  body?: string;
};

export type ForgeSummary = { id: string; kind: string; url: string; user: string | null; error?: string };
export type ForgeInfo = { forges: ForgeSummary[] };

export type PullRef = { forge: string; repo: string; number: number };

export type PullSummary = PullRef & {
  title: string;
  author: string;
  draft: boolean;
  createdAt: string;
  updatedAt: string;
  headSha: string;
  base: string;
  head: string;
  add: number;
  del: number;
  files: number;
  comments: number;
  checks: ChecksRollup;
  bots: BotVerdict[];
  needsReview: boolean;
  url: string;
};

export type PullList = { pulls: PullSummary[]; errors: Array<{ forge: string; error: string }> };

export type PullReviewSummary = { user: string; state: string; submittedAt: string; commitId: string; body: string; stale: boolean };

export type PullDetail = PullSummary & {
  body: string;
  mergeable: boolean | null;
  statuses: StatusCheck[];
  reviews: PullReviewSummary[];
  me: string | null;
};

export type PullFileStatus = "added" | "modified" | "deleted" | "renamed" | "copied";
export type PullFile = {
  path: string;
  previous?: string;
  status: PullFileStatus;
  add: number;
  del: number;
  binary: boolean;
  // Lines in the patch (hunk headers included) — the phone collapses big ones.
  lines: number;
  // Changes exactly when this file's patch changes — keys "viewed" state.
  patchHash: string;
};
export type PullFileList = { headSha: string; files: PullFile[] };

export type FileDiff = { path: string; headSha: string; patch: string; truncated: boolean; binary: boolean; lines: number };

export type PullCommit = { sha: string; subject: string; author: string; date: string };

// ── Pure helpers shared by host and phone ───────────────────────────────

const STATE_RANK: Record<StatusState, number> = { failure: 4, error: 4, pending: 3, warning: 2, success: 1, skipped: 0 };

/** Belt rollup: any failure/error → failure, then pending, then warning; skipped counts as success. */
export function rollupChecks(statuses: StatusCheck[], botContexts: ReadonlySet<string> = new Set()): ChecksRollup {
  const belt = statuses.filter((s) => !botContexts.has(s.context));
  if (!belt.length) return "none";
  const worst = belt.reduce((w, s) => (STATE_RANK[s.state] > STATE_RANK[w] ? s.state : w), "skipped" as StatusState);
  if (worst === "failure" || worst === "error") return "failure";
  if (worst === "pending") return "pending";
  if (worst === "warning") return "warning";
  return "success";
}

/**
 * Lift the headline and review-focus bullets out of a bot comment. Shape
 * (JEV): marker, `## Title`, blank, headline line(s), `### Review focus`,
 * bullets. Tolerant: anything missing just comes back undefined/empty.
 */
export function parseBotComment(body: string): { headline?: string; focus: string[] } {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  let headline: string | undefined;
  let seenTitle = false;
  const focus: string[] = [];
  let inFocus = false;
  for (const raw of lines) {
    const l = raw.trim();
    if (/^#{1,6}\s/.test(l)) {
      if (/^##\s/.test(l)) seenTitle = true;
      inFocus = /^#{2,6}\s+review focus\b/i.test(l);
      continue;
    }
    if (inFocus) {
      const bullet = /^[-*]\s+(.+)/.exec(l)?.[1];
      if (bullet) focus.push(bullet);
      else if (l && !l.startsWith("<!--")) inFocus = false;
      continue;
    }
    if (seenTitle && !headline && l && !l.startsWith("<!--") && !l.startsWith("|")) headline = l;
  }
  return { headline, focus };
}

export type DiffSlice = { path: string; previous?: string; status: PullFileStatus; binary: boolean; add: number; del: number; patch: string };

/**
 * Split a `git diff`-style unified diff (Forgejo's `pulls/{n}.diff`) into one
 * slice per file. Each slice keeps its `diff --git` header so it is a valid
 * patch on its own. Handles new/deleted/renamed/copied files, mode-only
 * changes, binaries and C-quoted paths.
 */
export function splitUnifiedDiff(diff: string): DiffSlice[] {
  return diff
    .replaceAll("\r\n", "\n")
    .split(/^(?=diff --git )/m)
    .filter((chunk) => chunk.startsWith("diff --git "))
    .map((chunk) => parseFileChunk(chunk.replace(/\n$/, "")));
}

function parseFileChunk(chunk: string): DiffSlice {
  const [head = "", ...hunks] = chunk.split(/^(?=@@ )/m);
  const headLines = head.split("\n");
  const hunkLines = hunks.flatMap((hunk) => hunk.split("\n"));
  let oldPath = pathUnlessRenamed(headLines[0] ?? "");
  let newPath = oldPath;
  let status: PullFileStatus = "modified";
  let binary = false;
  for (const l of headLines) {
    if (l.startsWith("new file mode")) status = "added";
    else if (l.startsWith("deleted file mode")) status = "deleted";
    else if (l.startsWith("rename from ")) { status = "renamed"; oldPath = unquotePath(l.slice(12)); }
    else if (l.startsWith("rename to ")) newPath = unquotePath(l.slice(10));
    else if (l.startsWith("copy from ")) { status = "copied"; oldPath = unquotePath(l.slice(10)); }
    else if (l.startsWith("copy to ")) newPath = unquotePath(l.slice(8));
    else if (l.startsWith("Binary files ") || l === "GIT binary patch") binary = true;
  }
  const add = hunkLines.filter((l) => l.startsWith("+")).length;
  const del = hunkLines.filter((l) => l.startsWith("-")).length;
  const slice: DiffSlice = { path: newPath, status, binary, add, del, patch: chunk };
  if (oldPath !== newPath) slice.previous = oldPath;
  return slice;
}

function pathUnlessRenamed(header: string): string {
  const sides = header.slice("diff --git ".length);
  return unquotePath(sides.slice((sides.length + 1) / 2)).slice("b/".length);
}

const ESCAPES = new Map([["n", "\n"], ["t", "\t"], ["r", "\r"], ["b", "\b"], ["f", "\f"], ["v", "\v"], ["a", "\u{7}"]]);

/** git's C-style path quoting: `"a/caf\303\251.txt"` → `a/café.txt`. Unquoted input passes through. */
export function unquotePath(s: string): string {
  if (!/^"[^]*"$/.test(s)) return s;
  return s.slice(1, -1).replaceAll(/(?:\\[0-3][0-7]{2})+|\\([^])/g, (escapes: string, letter?: string) =>
    letter === undefined ? decodeUtf8OrLatin1(escapes) : ESCAPES.get(letter) ?? letter);
}

function decodeUtf8OrLatin1(escapes: string): string {
  const bytes = escapes.slice(1).split("\\").map((octal) => Number.parseInt(octal, 8));
  try {
    return decodeURIComponent(bytes.map((byte) => `%${byte.toString(16).padStart(2, "0")}`).join(""));
  } catch {
    return String.fromCodePoint(...bytes);
  }
}

/** Cut a patch at a line boundary so it stays under `max` characters. */
export function truncatePatch(patch: string, max = FORGE_MAX_FILE_PATCH_CHARS): { patch: string; truncated: boolean } {
  if (patch.length <= max) return { patch, truncated: false };
  const cut = patch.lastIndexOf("\n", max);
  return { patch: patch.slice(0, cut > 0 ? cut : max), truncated: true };
}

export function countLines(s: string): number {
  return s === "" ? 0 : s.split("\n").length;
}

// ── Runtime guards (phone side) ─────────────────────────────────────────
// Each returns null when the value doesn't have the shape this client was
// built for — the caller turns that into one clear error instead of a
// half-rendered screen.

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => Number.isFinite(v);
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const optStr = (v: unknown) => v === undefined || isStr(v);
const STATES = new Set(["pending", "success", "error", "failure", "warning", "skipped"]);
const ROLLUPS = new Set(["success", "pending", "warning", "failure", "none"]);
const FILE_STATUSES = new Set(["added", "modified", "deleted", "renamed", "copied"]);

function arrayOf<T>(v: unknown, item: (x: unknown) => T | null): T[] | null {
  if (!Array.isArray(v)) return null;
  const out: T[] = [];
  for (const x of v) { const p = item(x); if (p === null) return null; out.push(p); }
  return out;
}

export function parseStatusCheck(v: unknown): StatusCheck | null {
  if (!isObj(v) || !isStr(v.context) || !isStr(v.state) || !STATES.has(v.state) || !isStr(v.description) || !optStr(v.url)) return null;
  return v as StatusCheck;
}

export function parseBotVerdict(v: unknown): BotVerdict | null {
  if (!isObj(v) || !isStr(v.name) || !isStr(v.state) || !(STATES.has(v.state) || v.state === "none") || !isStr(v.description)) return null;
  if (!optStr(v.url) || !optStr(v.headline) || !optStr(v.body) || !optStr(v.context)) return null;
  if (v.focus !== undefined && arrayOf(v.focus, (x) => (isStr(x) ? x : null)) === null) return null;
  return v as BotVerdict;
}

export function parsePullSummary(v: unknown): PullSummary | null {
  if (!isObj(v)) return null;
  const strs = ["forge", "repo", "title", "author", "createdAt", "updatedAt", "headSha", "base", "head", "url"] as const;
  const nums = ["number", "add", "del", "files", "comments"] as const;
  if (strs.some((k) => !isStr(v[k])) || nums.some((k) => !isNum(v[k]))) return null;
  if (!isBool(v.draft) || !isBool(v.needsReview) || !isStr(v.checks) || !ROLLUPS.has(v.checks)) return null;
  if (arrayOf(v.bots, parseBotVerdict) === null) return null;
  return v as PullSummary;
}

export function parsePullList(v: unknown): PullList | null {
  if (!isObj(v)) return null;
  const pulls = arrayOf(v.pulls, parsePullSummary);
  const errors = arrayOf(v.errors, (e) => (isObj(e) && isStr(e.forge) && isStr(e.error) ? (e as PullList["errors"][number]) : null));
  return pulls && errors ? { pulls, errors } : null;
}

export function parsePullDetail(v: unknown): PullDetail | null {
  if (!parsePullSummary(v)) return null;
  const o = v as Obj;
  if (!isStr(o.body) || !(o.mergeable === null || isBool(o.mergeable)) || !(o.me === null || isStr(o.me))) return null;
  if (arrayOf(o.statuses, parseStatusCheck) === null) return null;
  const reviews = arrayOf(o.reviews, (r) =>
    isObj(r) && isStr(r.user) && isStr(r.state) && isStr(r.submittedAt) && isStr(r.commitId) && isStr(r.body) && isBool(r.stale) ? (r as PullReviewSummary) : null);
  return reviews ? (o as PullDetail) : null;
}

export function parsePullFile(v: unknown): PullFile | null {
  if (!isObj(v) || !isStr(v.path) || !optStr(v.previous) || !isStr(v.status) || !FILE_STATUSES.has(v.status)) return null;
  if (!isNum(v.add) || !isNum(v.del) || !isNum(v.lines) || !isBool(v.binary) || !isStr(v.patchHash)) return null;
  return v as PullFile;
}

export function parsePullFileList(v: unknown): PullFileList | null {
  if (!isObj(v) || !isStr(v.headSha)) return null;
  const files = arrayOf(v.files, parsePullFile);
  return files ? { headSha: v.headSha, files } : null;
}

export function parseFileDiff(v: unknown): FileDiff | null {
  if (!isObj(v) || !isStr(v.path) || !isStr(v.headSha) || !isStr(v.patch) || !isBool(v.truncated) || !isBool(v.binary) || !isNum(v.lines)) return null;
  return v as FileDiff;
}

export function parsePullCommits(v: unknown): PullCommit[] | null {
  return arrayOf(v, (c) => (isObj(c) && isStr(c.sha) && isStr(c.subject) && isStr(c.author) && isStr(c.date) ? (c as PullCommit) : null));
}

export function parseForgeInfo(v: unknown): ForgeInfo | null {
  if (!isObj(v)) return null;
  const forges = arrayOf(v.forges, (f) =>
    isObj(f) && isStr(f.id) && isStr(f.kind) && isStr(f.url) && (f.user === null || isStr(f.user)) && optStr(f.error) ? (f as ForgeSummary) : null);
  return forges ? { forges } : null;
}
