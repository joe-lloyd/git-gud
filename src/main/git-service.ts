import simpleGit, {
  type SimpleGit,
  type LogResult,
  type StatusResult,
} from "simple-git";
import { spawn } from "child_process";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "fs";
import { access, readFile } from "fs/promises";
import { tmpdir } from "os";
import { isAbsolute, join } from "path";
import { readChangeFacts, readChanges } from "./change-reader";
import type { ChangeFacts, ChangeSummary } from "./peer-protocol";
import { planRebase, type RebaseRefusal, type RebaseStep } from "./rebase-plan";
import {
  buildReviewRefspec,
  classifyReviewPushError,
  buildChangeRefFetchSpecs,
  changeRefKeepSet,
  CHANGE_REF_PREFIX,
  PATCHSET_REF_PREFIX,
  type ChangeRefSyncEntry,
  type GerritRefKind,
  type PushForReviewOptions,
  type ReviewPushErrorKind,
} from "./gerrit-utils";

// Strip ANSI/VT escape sequences so the captured log is readable plain text
// and safe to paste into an LLM. Full terminal emulation is a non-goal.
// eslint-disable-next-line no-control-regex -- ANSI sequences start with the escape character
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

export type CommitStreamChunk = { stream: "stdout" | "stderr"; chunk: string };
export type CommitStreamResult = {
  success: boolean;
  error?: string;
  output: string;
  exitCode: number | null;
  hooksRan: boolean;
};

// One git command + its response, for the git-activity console. `exitCode` is
// only known for the spawn-based commit path; simple-git's outputHandler gives
// output but not the code, so `failed` is derived from git's stderr there.
// `kind` lets the console hide routine read-only polling (status/log/refs…)
// while always surfacing mutations (rebase, reset, pull…). `expected` marks
// probe commands that may legitimately fail (asking git for an object that
// may not exist — an untracked file's index entry, a new file in HEAD); the
// console renders those as a warning, not a failure.
export type GitActivity = {
  id: string;
  repoPath: string;
  args: string[];
  output: string;
  failed: boolean;
  kind: "read" | "write";
  expected?: boolean;
  exitCode?: number | null;
  durationMs: number;
  ts: number;
};

// Commands that never mutate the repo. Anything not recognized is treated as
// a write so new mutations are never accidentally hidden from the console.
const READ_COMMANDS = new Set([
  "log", "show", "diff", "diff-tree", "status", "for-each-ref",
  "symbolic-ref", "rev-parse", "rev-list", "reflog", "ls-files", "ls-remote",
  "cat-file", "merge-base", "describe", "shortlog", "name-rev",
  "format-patch", "count-objects", "var", "check-ignore",
]);

export function classifyGitArgs(args: string[]): "read" | "write" {
  // Skip global flags to find the subcommand: `-c <cfg>` and `-C <dir>` take
  // a value; other leading dashes are standalone.
  let i = 0;
  while (i < args.length) {
    const a = args[i];
    if (a === "-c" || a === "-C") { i += 2; continue; }
    if (a.startsWith("-")) { i++; continue; }
    break;
  }
  const cmd = args[i] ?? "";
  const sub = args[i + 1] ?? "";
  if (READ_COMMANDS.has(cmd)) return "read";
  if (cmd === "stash" && sub === "list") return "read";
  if (cmd === "worktree" && sub === "list") return "read";
  if (cmd === "branch" && args.includes("--list")) return "read";
  if (cmd === "tag" && (i + 1 >= args.length || sub.startsWith("-l"))) return "read";
  if (cmd === "remote") return sub === "" || sub === "-v" || sub === "show" ? "read" : "write";
  if (cmd === "config" && args.includes("--get")) return "read";
  if (cmd === "rerere" && sub === "status") return "read";
  if (cmd === "clean" && args.includes("-n")) return "read";
  return "write";
}

let activitySeq = 0;

// Extra log-format field: the commit's Gerrit Change-Id trailer value(s),
// space-separated. Requires git ≥ 2.22 (`key=` in trailers format); older
// gits print the specifier literally, which the parser treats as "no value".
const TRAILER_FIELD = "%(trailers:key=Change-Id,valueonly,separator=%x20)";

// %D only decorates HEAD/heads/remotes/tags/stash by default — mirrored
// Gerrit change refs (refs/gitgud/changes/*) need an explicit opt-in, and
// once --decorate-refs is used the default set must be restated (HEAD
// included, or the "HEAD -> branch" arrow disappears).
const DECORATE_ARGS = [
  "--decorate-refs=HEAD",
  "--decorate-refs=refs/heads",
  "--decorate-refs=refs/remotes",
  "--decorate-refs=refs/tags",
  "--decorate-refs=refs/stash",
  "--decorate-refs=refs/gitgud/changes",
  "--decorate-refs=refs/gitgud/patchsets",
];

// Older patchsets of open Gerrit changes live here (see gerrit-utils'
// PATCHSET_REF_PREFIX). Walked only on request — by default the graph shows
// one node per change, like plain git would.
const GERRIT_PATCHSETS_GLOB = "refs/gitgud/patchsets";

// The ref namespaces the graph walks by default. `--all` would also drag in
// every tool-private namespace (T3 Chat's refs/t3/checkpoints/*, jj/gerrit
// scratch refs, refs/notes, …), whose commits then show up as undecorated
// nodes and extra lanes in someone's tree. Those are opt-in via
// getLog({ includeOtherRefs: true }).
const DEFAULT_LOG_REFS = [
  "HEAD",
  "--branches",
  "--tags",
  "--remotes",
  "--glob=refs/gitgud/changes",
];

// Gerrit tooling sometimes fetches refs/changes/* into remote-tracking refs
// (refs/remotes/<remote>/changes/<nn>/<change>/<ps|meta>). The /meta side is
// NoteDb bookkeeping — root-parented "Update patch set N" chains that would
// render as bogus history threaded through the graph, with the real change
// node stacked under them as if it were part of that chain; the numbered side
// duplicates our refs/gitgud/changes mirror. In Gerrit mode both are kept out
// of the walk and the decorations.
//
// Pattern spellings differ because git matches --exclude for --remotes
// against the SHORT name (origin/changes/…) while --decorate-refs-exclude and
// --exclude for --all match the FULL refname. `*` crosses `/` in both.
const GERRIT_REMOTE_CHANGE_GLOB_SHORT = "*/changes/*";
const GERRIT_REMOTE_CHANGE_GLOB_FULL = "refs/remotes/*/changes/*";

// --exclude only applies to the next ref-listing option, so it must sit
// immediately before --remotes.
const GERRIT_LOG_REFS = DEFAULT_LOG_REFS.flatMap((arg) =>
  arg === "--remotes" ? [`--exclude=${GERRIT_REMOTE_CHANGE_GLOB_SHORT}`, arg] : [arg],
);

// Sidebar counterpart: refs/remotes/<remote>/changes/<nn>/<change>/<ps|meta>
// short names, matched against the name after the refs/remotes/ prefix.
const GERRIT_REMOTE_CHANGE_RE = /^[^/]+\/changes\/\d+\/\d+\/(?:\d+|meta)$/;

// Namespaces already covered by DEFAULT_LOG_REFS — anything else is "other".
const KNOWN_REF_PREFIXES = [
  "refs/heads/",
  "refs/remotes/",
  "refs/tags/",
  "refs/stash",
  "refs/gitgud/",
];

/** A tool-private ref namespace found in the repo, e.g. `refs/t3` ×3. */
export interface OtherRefNamespace {
  /** Namespace prefix, e.g. "refs/t3". */
  namespace: string;
  /** How many refs live under it. */
  count: number;
}

// Auth is injected into network commands as
//   -c http.<host>.extraheader=AUTHORIZATION: basic <base64-credential>
// (see main/index.ts and provider-service.ts). Those argv strings flow into
// the Git Activity log, which renders in the UI — so the credential must be
// stripped BEFORE an activity record is emitted, and any echo of it in the
// command output scrubbed too. Exported for tests.
const REDACTED = "AUTHORIZATION: ␡redacted␡";
export function redactAuthArgs(args: string[]): { args: string[]; secrets: string[] } {
  const secrets: string[] = [];
  const safe = args.map((a) => {
    const m = /^(http\.[^=]*\.extraheader=)([\s\S]+)/i.exec(a);
    if (!m) return a;
    secrets.push(m[2]);
    return `${m[1]}${REDACTED}`;
  });
  return { args: safe, secrets };
}
export function scrubSecrets(output: string, secrets: string[]): string {
  let s = output;
  for (const secret of secrets) {
    s = s.split(secret).join(REDACTED);
    // Also scrub the bare credential in case git echoes just the value
    const cred = /\s(\S+)$/.exec(secret)?.[1];
    if (cred) s = s.split(cred).join("␡redacted␡");
  }
  return s;
}

export interface CommitNode {
  sha: string;
  shortSha: string;
  message: string;
  author: string;
  email: string;
  date: string;
  timestamp: number;
  parents: string[];
  refs: string[]; // branch/tag labels attached to this commit
  changeId?: string; // Gerrit Change-Id trailer, when present
}

export interface BranchInfo {
  name: string;
  current: boolean;
  sha: string;
  remote?: string;
}

export interface BranchData {
  local: BranchInfo[];
  remote: BranchInfo[];
}

export interface TagInfo {
  name: string;
  sha: string;
}

export interface StashInfo {
  index: number;
  message: string;
  sha: string;
}

export interface WorktreeInfo {
  path: string;
  branch: string;
  sha: string;
  isMain: boolean;
}

// View-only diff options. `ignoreWhitespace` (-w) means the shown hunks no
// longer match the real index patch — callers must not offer hunk staging
// off such a diff. `fullUntracked` is the user's explicit "load the whole
// file anyway" override for the untracked-preview size cap below.
export interface DiffViewOpts {
  wordDiff?: boolean;
  ignoreWhitespace?: boolean;
  fullUntracked?: boolean;
}

// ── Large-file guards ────────────────────────────────────────────────────────
// Diff plumbing materializes whole files as JS strings in the MAIN process.
// A big enough file pushes the V8 heap over its limit, which is a fatal,
// uncatchable abort of the entire app (SIGTRAP via brk — seen in the wild).
// Every whole-file path checks these caps first and reports why content was
// withheld so the renderer can tell the user instead of silently degrading.
export const SOURCE_MAX_BYTES = 10_000_000; // whole-file highlight sources
export const UNTRACKED_PREVIEW_MAX_BYTES = 1_000_000; // auto-shown untracked preview
export const UNTRACKED_LOAD_MAX_BYTES = 50_000_000; // "load entire file" ceiling

// Full old/new file text for whole-file highlighting, or the reason it was
// withheld. Empty texts + `skipped` → the viewer falls back to excerpt
// highlighting and surfaces the reason.
export interface DiffSources {
  oldText: string;
  newText: string;
  skipped?: { reason: "too-large" | "binary"; sizeBytes: number; limitBytes: number };
}

// A file diff plus an optional notice about a size/binary fallback the user
// should know about (and may override via `DiffViewOpts.fullUntracked`).
export interface FileDiffResult {
  diff: string;
  notice?: {
    reason: "untracked-large" | "untracked-binary";
    sizeBytes: number;
    shownBytes: number;
    /** `diff` holds only the first part of the file. */
    truncated: boolean;
    /** A re-request with `fullUntracked: true` is allowed at this size. */
    canLoadFull: boolean;
  };
}

// NUL byte in the leading bytes → not text; +line previews and highlighting
// are useless regardless of size.
function looksBinary(text: string): boolean {
  return text.slice(0, 8192).includes("\u0000");
}

function diffViewFlags(opts: DiffViewOpts): string[] {
  return [
    ...(opts.wordDiff ? ["--word-diff=porcelain"] : []),
    ...(opts.ignoreWhitespace ? ["-w"] : []),
  ];
}

export interface FileChange {
  path: string;
  status: string;
  add?: number;
  del?: number;
}

export interface RepoStatus {
  staged: FileChange[];
  unstaged: FileChange[];
  untracked: string[];
  branch: string;
  ahead: number;
  behind: number;
  conflict?: ConflictState;
  inBisect: boolean;
  // Set when core.hooksPath points at a directory that doesn't exist — git
  // then silently runs zero hooks. Holds the configured value for display.
  hooksPathBroken?: string;
}

export type ConflictOp = "merge" | "rebase" | "cherry-pick" | "revert" | "stash";
export interface ConflictState {
  inMerge: boolean;
  inRebase: boolean;
  rebaseKind?: "apply" | "merge";
  inCherryPick: boolean;
  inRevert: boolean;
  // Unmerged paths with no operation sentinel — a conflicted `stash pop/apply`.
  inStashApply: boolean;
  // The paused operation the UI should drive; undefined when the repo is idle.
  op?: ConflictOp;
  conflictedFiles: string[];
}

// Serializable description of a working-tree-sensitive operation for
// GitService.autoFix(). A plain object (not a closure) so the call survives
// the peer proxy: a remote repo forwards `autoFix(label, op, opts)` verbatim
// and the host dispatches it locally.
export type AutoFixOp =
  | { method: "merge"; args: [branch: string] }
  | { method: "cherryPick"; args: [sha: string] }
  | { method: "revert"; args: [sha: string] }
  | { method: "cherryPickMany"; args: [shas: string[]] }
  | { method: "revertMany"; args: [shas: string[]] };

// Outcome of an operation run through GitService.autoFix(). `steps` is the
// human-readable log of what the fixer did (shown verbatim in the toast so the
// user always sees exactly which stash/retry happened on their behalf).
export interface AutoFixResult {
  success: boolean;
  error?: string;
  kind?: string;
  // True when at least one automatic fix (a stash) was applied.
  autoFixed: boolean;
  steps: string[];
  // Message of a stash the fixer left on the stack — either by design
  // (checkout never re-applies onto the new branch) or because re-applying
  // conflicted / was refused. Never silently dropped.
  stashKept?: string;
  // The operation (or the stash re-apply) is paused on conflicts; the conflict
  // panel takes over from here.
  conflict?: boolean;
}

export type ConflictSection =
  | { kind: "shared"; text: string }
  | { kind: "conflict"; current: string; incoming: string; currentLabel: string; incomingLabel: string };

// Files and directories git keeps in its git-dir while an operation is paused.
const CONTROL_FILES = [
  "MERGE_HEAD",
  "rebase-merge",
  "rebase-apply",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "BISECT_LOG",
] as const;
type ControlFile = (typeof CONTROL_FILES)[number];

const FULL_SHA_RE = /^[0-9a-f]{40,64}$/;

export interface CommitOpts {
  subject: string;
  body?: string;
  noVerify?: boolean;
  signoff?: boolean;
}

/** One row of the interactive rebase dialog. */
export type RebaseCommitInfo = { sha: string; shortSha: string; message: string };

const REBASE_REFUSALS: Record<RebaseRefusal, string> = {
  empty: "Nothing to rebase.",
  stale: "The branch has changed since this list was opened. Open the interactive rebase again to see its current commits.",
  "squashes-oldest": "The oldest commit can't be squashed: there's no earlier commit in the list to fold it into.",
};

const SEQUENCE_EDITOR = `
const { copyFileSync, readFileSync } = require("fs");
const { dirname, join } = require("path");
const todo = process.argv[2];
const tip = readFileSync(join(dirname(todo), "orig-head"), "utf8").trim();
if (tip !== process.env.GITGUD_REBASE_TIP) {
  console.error(process.env.GITGUD_REBASE_STALE);
  process.exit(1);
}
copyFileSync(process.env.GITGUD_REBASE_TODO, todo);
`;

export class GitService {
  private git: SimpleGit;
  private repoPath: string;
  private getAuth?: () => string[];
  private onActivity?: (rec: GitActivity) => void;

  constructor(
    repoPath: string,
    // Returns ready-made `-c http.<host>.extraheader=…` pairs for every
    // signed-in provider (GitHub / GitLab / Bitbucket). Built by the caller so
    // this class stays provider-agnostic.
    getAuth?: () => string[],
    onActivity?: (rec: GitActivity) => void,
  ) {
    this.repoPath = repoPath;
    this.getAuth = getAuth;
    this.onActivity = onActivity;
    // Central capture of every git command this instance runs. simple-git's
    // outputHandler is invoked per spawned process with its stdout/stderr
    // streams (but not the exit code), so we accumulate output and emit when
    // both streams end, deriving `failed` from git's own error lines.
    this.git = simpleGit(repoPath).outputHandler((_command, stdout, stderr, args) => {
      if (!this.onActivity) return;
      const expected = this.consumeProbe(args ?? []);
      const id = `${Date.now()}-${activitySeq++}`;
      const start = Date.now();
      const MAX = 200_000;
      let out = "";
      const append = (d: Buffer) => { if (out.length < MAX) out += d.toString("utf8"); };
      let pending = 0;
      let emitted = false;
      const emit = () => {
        if (emitted) return;
        emitted = true;
        const clean = out.replace(ANSI_RE, "");
        // Never let injected credentials reach the renderer's activity log.
        const { args: safeArgs, secrets } = redactAuthArgs(args ?? []);
        this.onActivity?.({
          id,
          repoPath: this.repoPath,
          args: safeArgs,
          output: scrubSecrets(clean, secrets),
          failed: /^(fatal|error):/m.test(clean),
          kind: classifyGitArgs(args ?? []),
          expected: expected || undefined,
          durationMs: Date.now() - start,
          ts: start,
        });
      };
      const watch = (s: NodeJS.ReadableStream | undefined) => {
        if (!s) return;
        pending++;
        s.on("data", append);
        const finish = () => { pending--; if (pending <= 0) emit(); };
        s.on("end", finish);
        s.on("error", finish);
      };
      watch(stdout);
      watch(stderr);
      if (pending === 0) emit(); // no streams — emit an empty record
    });
  }

  private getAuthConfigs(): string[] {
    return this.getAuth?.() ?? [];
  }

  async isRepo(): Promise<boolean> {
    try {
      // Not `git status`: that scans the whole working tree to answer yes or no.
      // --shared-index-path makes git read the index, so a damaged one still
      // fails here. It prints a second line only for a split index.
      const out = await this.git.raw(["rev-parse", "--is-inside-work-tree", "--shared-index-path"]);
      return out.startsWith("true");
    } catch {
      return false;
    }
  }

  // Whether this repo has Gerrit mode switched on (repo-local git config,
  // written by the renderer's Gerrit settings). Gates the refs/remotes
  // change-ref exclusions so non-Gerrit repos keep today's behavior even if
  // they happen to have a branch named changes/….
  private async isGerritEnabled(): Promise<boolean> {
    try {
      const v = await this.git.raw(["config", "--get", "gitgud.gerrit.enabled"]);
      return v.trim() === "true";
    } catch {
      return false; // unset key exits non-zero
    }
  }

  async getLog(
    limit = 500,
    opts: { includeOtherRefs?: boolean; includeGerritPatchsets?: boolean } = {},
  ): Promise<CommitNode[]> {
    // Use ASCII unit-separator \x1f between fields so empty %D never collapses
    // into the message line (which happens with newline-only separators).
    const FS = "\x1f";

    // Older stashes live only in the reflog of refs/stash, so --all wouldn't
    // pick them up. Pass each stash SHA explicitly to include the whole stack.
    const [stashRaw, gerritMode] = await Promise.all([
      this.git.raw(["stash", "list", "--format=%H"]).catch(() => ""), // no stashes
      this.isGerritEnabled(),
    ]);
    const extraRefs = stashRaw.trim().split("\n").filter(Boolean);

    // Showing other refs means decorating them too, otherwise their commits
    // arrive as anonymous nodes with no hint of where they came from.
    const decorate = opts.includeOtherRefs
      // "refs/*" (glob, not a bare prefix) is what actually matches every
      // namespace — a bare "refs" decorates nothing.
      ? [...DECORATE_ARGS, "--decorate-refs=refs/*"]
      : [...DECORATE_ARGS];
    // A commit excluded from the walk can still be reached another way (the
    // numbered patchset ref points at the same commit as our gitgud mirror),
    // so its pill has to be suppressed separately from the walk.
    if (gerritMode) decorate.push(`--decorate-refs-exclude=${GERRIT_REMOTE_CHANGE_GLOB_FULL}`);

    // Older patchsets are opt-in: --all would otherwise drag every mirrored
    // patchset in whenever other refs are shown, so exclude the namespace
    // unless asked for it. (--exclude applies to the next listing option.)
    const walkRefs = opts.includeOtherRefs
      ? [
          ...(opts.includeGerritPatchsets ? [] : [`--exclude=${GERRIT_PATCHSETS_GLOB}/*`]),
          ...(gerritMode ? [`--exclude=${GERRIT_REMOTE_CHANGE_GLOB_FULL}`] : []),
          "--all",
        ]
      : [
          ...(gerritMode ? GERRIT_LOG_REFS : DEFAULT_LOG_REFS),
          ...(gerritMode && opts.includeGerritPatchsets ? [`--glob=${GERRIT_PATCHSETS_GLOB}`] : []),
        ];

    const rawOutput = await this.git.raw([
      "log",
      `--max-count=${limit}`,
      ...walkRefs,
      "--parents",
      // --date-order still guarantees child-before-parent (the lane
      // algorithm's invariant) but interleaves branches by commit time, so
      // a feature commit merged later doesn't surface above older mainline
      // history the way --topo-order would group it.
      "--date-order",
      ...decorate,
      `--format=COMMIT_SEP%n%H${FS}%P${FS}%an${FS}%ae${FS}%aI${FS}%D${FS}${TRAILER_FIELD}${FS}%s`,
      ...extraRefs,
    ]);
    const commits = parseRawLog(rawOutput);
    this.parentsBySha.clear();
    for (const c of commits) this.rememberParents(c.sha, c.parents);
    // git before about 2.35 ignores the --decorate-refs filters for %D, so the
    // exclude above does nothing there. Drop the same refs here, as the sidebar does.
    if (gerritMode) for (const c of commits) c.refs = c.refs.filter((r) => !GERRIT_REMOTE_CHANGE_RE.test(r));
    return commits;
  }

  /**
   * Tool-private ref namespaces present in this repo (refs/t3, refs/notes, …),
   * newest-count first. Drives the "Other refs" toggle's label so the user can
   * see exactly what turning it on would add to the graph.
   */
  async getOtherRefNamespaces(): Promise<OtherRefNamespace[]> {
    let raw: string;
    try {
      raw = await this.git.raw(["for-each-ref", "--format=%(refname)"]);
    } catch {
      return [];
    }
    const counts = new Map<string, number>();
    for (const ref of raw.trim().split("\n").filter(Boolean)) {
      if (KNOWN_REF_PREFIXES.some((p) => ref.startsWith(p))) continue;
      // Group at the namespace level: refs/t3/checkpoints/<id>/turn/0 → refs/t3
      const parts = ref.split("/");
      const namespace = parts.length >= 2 ? `${parts[0]}/${parts[1]}` : ref;
      counts.set(namespace, (counts.get(namespace) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([namespace, count]) => ({ namespace, count }))
      .sort((a, b) => b.count - a.count || a.namespace.localeCompare(b.namespace));
  }

  async getBranches(): Promise<BranchData> {
    // simple-git's branch summary returns short SHAs; the graph keys rows by
    // full SHA, so clicks wouldn't scroll-to-commit. Use for-each-ref for full
    // SHAs and read HEAD separately to flag the current branch.
    const [refsRaw, headRaw, gerritMode] = await Promise.all([
      this.git.raw([
        "for-each-ref",
        "--format=%(refname)\x1f%(objectname)",
        "refs/heads",
        "refs/remotes",
      ]),
      this.git.raw(["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => ""),
      this.isGerritEnabled(),
    ]);
    const currentBranch = headRaw.trim();

    const local: BranchInfo[] = [];
    const remote: BranchInfo[] = [];

    for (const line of refsRaw.trim().split("\n").filter(Boolean)) {
      const [refname, sha] = line.split("\x1f");
      if (refname.startsWith("refs/heads/")) {
        const name = refname.slice("refs/heads/".length);
        local.push({ name, current: name === currentBranch, sha });
      } else if (refname.startsWith("refs/remotes/")) {
        const name = refname.slice("refs/remotes/".length);
        if (name.endsWith("/HEAD")) continue;
        // Gerrit patchset/meta refs fetched under refs/remotes aren't
        // branches; getLog excludes their commits, so a sidebar entry would
        // point at nothing in the graph.
        if (gerritMode && GERRIT_REMOTE_CHANGE_RE.test(name)) continue;
        remote.push({ name, current: false, sha });
      }
    }

    return { local, remote };
  }

  async getTags(): Promise<TagInfo[]> {
    try {
      // %(*objectname) dereferences annotated tags to the commit they point at;
      // empty for lightweight tags, where %(objectname) is already the commit.
      const raw = await this.git.raw([
        "for-each-ref",
        // Newest first. creatordate = tagger date for annotated tags, commit
        // date for lightweight tags, so both kinds sort by when they appeared.
        "--sort=-creatordate",
        "--format=%(refname:short)\x1f%(objectname)\x1f%(*objectname)",
        "refs/tags",
      ]);
      return raw
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [name, obj, deref] = line.split("\x1f");
          return { name, sha: deref || obj };
        });
    } catch {
      return [];
    }
  }

  async getStashes(): Promise<StashInfo[]> {
    try {
      const raw = await this.git.raw(["stash", "list", "--format=%gd %H %gs"]);
      return raw
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line, i) => {
          const match = line.match(/stash@\{(\d+)\}\s+([0-9a-f]+)\s+(.+)/);
          return {
            index: match ? parseInt(match[1]) : i,
            sha: match ? match[2] : "",
            message: match ? match[3] : line,
          };
        });
    } catch {
      return [];
    }
  }

  async getStatus(): Promise<RepoStatus> {
    const [status, controlFiles, hooksPathBroken] = await Promise.all([
      this.git.status() as Promise<StatusResult>,
      this.readControlFiles(),
      this.getBrokenHooksPath(),
    ]);

    const isChanged = (code: string) => Boolean(code) && code !== " " && code !== "?";
    const hasStaged = status.files.some((f) => isChanged(f.index));
    const hasUnstaged = status.files.some((f) => isChanged(f.working_dir));

    let stagedStats: LineCounts = new Map();
    let unstagedStats: LineCounts = new Map();
    try {
      const [stagedRaw, unstagedRaw] = await Promise.all([
        hasStaged ? this.git.raw(["diff", "--cached", "--numstat", "-z"]) : "",
        hasUnstaged ? this.git.raw(["diff", "--numstat", "-z"]) : "",
      ]);
      stagedStats = parseNumstat(stagedRaw);
      unstagedStats = parseNumstat(unstagedRaw);
    } catch {
      /* ignore numstat errors */
    }

    const staged: FileChange[] = [];
    const unstaged: FileChange[] = [];

    for (const file of status.files) {
      if (isChanged(file.index)) {
        staged.push({
          path: file.path,
          status: file.index,
          ...stagedStats.get(file.path),
        });
      }
      if (isChanged(file.working_dir)) {
        unstaged.push({
          path: file.path,
          status: file.working_dir,
          ...unstagedStats.get(file.path),
        });
      }
    }

    return {
      staged,
      unstaged,
      untracked: status.not_added,
      branch: status.current || "HEAD",
      // Counted by `git status -b` itself; both 0 when the upstream is gone.
      ahead: status.ahead,
      behind: status.behind,
      conflict: conflictStateFrom(controlFiles, status.conflicted),
      inBisect: controlFiles.has("BISECT_LOG"),
      hooksPathBroken,
    };
  }

  // core.hooksPath aimed at a missing directory makes git run zero hooks with
  // no warning (find_hook just returns null). Classic trap: husky's gitignored
  // `.husky/_` shim dir absent in a fresh worktree, or `install --ignore-scripts`
  // skipping the `prepare` script that generates it. Returns the configured
  // value when broken so the commit UI can warn, undefined otherwise.
  private async getBrokenHooksPath(): Promise<string | undefined> {
    try {
      // `--type=path` expands `~`. A relative path resolves against the
      // worktree root — where git runs hooks (githooks(5)).
      const hooksPath = (
        await this.git.raw(["config", "--type=path", "--get", "core.hooksPath"])
      ).trim();
      if (!hooksPath) return undefined;
      const resolved = isAbsolute(hooksPath) ? hooksPath : join(this.repoPath, hooksPath);
      return existsSync(resolved) ? undefined : hooksPath;
    } catch {
      return undefined; // unset → git exits non-zero; default hooks dir needs no check
    }
  }

  // Which of git's control files exist right now — the same files git itself
  // uses to know "we're paused". git names the git-dir rather than us assuming
  // `‹repo›/.git`: in a linked worktree `.git` is a file and the in-progress
  // state lives under `‹main-gitdir›/worktrees/‹name›/`.
  private async readControlFiles(): Promise<ReadonlySet<ControlFile>> {
    const found = new Set<ControlFile>();
    try {
      const gitDir = (await this.git.raw(["rev-parse", "--absolute-git-dir"])).replace(/\r?\n$/, "");
      await Promise.all(CONTROL_FILES.map(async (name) => {
        try {
          await access(join(gitDir, name));
          found.add(name);
        } catch { /* absent */ }
      }));
    } catch { /* not a repo */ }
    return found;
  }

  async isBisecting(): Promise<boolean> {
    return (await this.readControlFiles()).has("BISECT_LOG");
  }

  // Detect mid-flight merge/rebase + enumerate unmerged paths. `conflictedFiles`
  // may be empty while inMerge or inRebase is true: that's the "everything
  // resolved, awaiting --continue" state.
  async getConflictState(): Promise<ConflictState> {
    const [controlFiles, unmerged] = await Promise.all([
      this.readControlFiles(),
      // -z: without it git quotes non-ASCII paths, and no such file exists.
      this.git.raw(["diff", "--name-only", "--diff-filter=U", "-z"]).catch(() => ""),
    ]);
    return conflictStateFrom(controlFiles, unmerged.split("\0").filter(Boolean));
  }

  // ── Paused-operation controls ──────────────────────────────────────────────
  // One entry point per verb so the panel can drive whichever operation is
  // paused without knowing git's per-command spelling. GIT_EDITOR=true keeps
  // every continue from opening an interactive editor.
  async operationContinue(op: ConflictOp): Promise<{ success: boolean; error?: string }> {
    try {
      const g = this.git.env({ ...process.env, GIT_EDITOR: "true" });
      if (op === "rebase") await g.raw(["rebase", "--continue"]);
      else if (op === "merge") await g.raw(["commit", "--no-edit"]);
      else if (op === "cherry-pick") await g.raw(["cherry-pick", "--continue"]);
      else if (op === "revert") await g.raw(["revert", "--continue"]);
      // 'stash': once every file is staged there is nothing to continue — the
      // re-applied changes simply sit in the index/working tree.
      return { success: true };
    } catch (e) { return { success: false, error: String(e) }; }
  }
  async operationAbort(op: ConflictOp): Promise<{ success: boolean; error?: string }> {
    try {
      if (op === "rebase") await this.git.raw(["rebase", "--abort"]);
      else if (op === "merge") await this.git.raw(["merge", "--abort"]);
      else if (op === "cherry-pick") await this.git.raw(["cherry-pick", "--abort"]);
      else if (op === "revert") await this.git.raw(["revert", "--abort"]);
      else if (op === "stash") {
        // The stash entry survives a conflicted pop, so restoring the
        // conflicted paths from HEAD loses nothing. Files the stash applied
        // cleanly are left in place — only the conflicted ones are reverted.
        const files = (await this.getConflictState()).conflictedFiles;
        if (files.length > 0) {
          // Literal, or `[ab].txt` would also throw away edits in `a.txt`.
          await this.git.raw(["--literal-pathspecs", "reset", "-q", "--", ...files]);
          await this.git.raw(["--literal-pathspecs", "checkout", "--", ...files]);
        }
      }
      return { success: true };
    } catch (e) { return { success: false, error: String(e) }; }
  }
  async operationSkip(op: ConflictOp): Promise<{ success: boolean; error?: string }> {
    try {
      const g = this.git.env({ ...process.env, GIT_EDITOR: "true" });
      if (op === "rebase") await g.raw(["rebase", "--skip"]);
      else if (op === "cherry-pick") await g.raw(["cherry-pick", "--skip"]);
      else if (op === "revert") await g.raw(["revert", "--skip"]);
      else return { success: false, error: `Nothing to skip during a ${op}.` };
      return { success: true };
    } catch (e) { return { success: false, error: String(e) }; }
  }

  // Staging a previously-conflicted file is git's way of marking it resolved.
  async markResolved(files: string[]): Promise<void> {
    await this.git.add(files);
  }

  // Read a conflicted file and split it into shared sections and conflict
  // blocks. Markers come straight from git: `<<<<<<< X` … `=======` … `>>>>>>> Y`.
  // The labels after the chevrons usually identify which side is which
  // (HEAD vs the incoming branch / commit being replayed).
  async getConflictFile(filePath: string): Promise<{ path: string; sections: ConflictSection[] }> {
    const path = await import("path");
    const fsp = await import("fs/promises");
    const raw = await fsp.readFile(path.join(this.repoPath, filePath), "utf8");
    const sections: ConflictSection[] = [];
    const lines = raw.split("\n");
    let i = 0;
    let sharedBuf: string[] = [];
    const flushShared = () => {
      if (sharedBuf.length === 0) return;
      sections.push({ kind: "shared", text: sharedBuf.join("\n") });
      sharedBuf = [];
    };
    while (i < lines.length) {
      const line = lines[i];
      if (line.startsWith("<<<<<<<")) {
        flushShared();
        const currentLabel = line.slice(8).trim() || "current";
        const currentLines: string[] = [];
        const incomingLines: string[] = [];
        i++;
        // Read until separator, capturing "current" (HEAD/ours)
        while (i < lines.length && !lines[i].startsWith("=======")) {
          currentLines.push(lines[i]);
          i++;
        }
        // Skip the `=======` line
        i++;
        // Read until closing marker, capturing "incoming" (theirs)
        while (i < lines.length && !lines[i].startsWith(">>>>>>>")) {
          incomingLines.push(lines[i]);
          i++;
        }
        const incomingLabel = i < lines.length ? lines[i].slice(8).trim() || "incoming" : "incoming";
        i++; // consume closing marker
        sections.push({
          kind: "conflict",
          current: currentLines.join("\n"),
          incoming: incomingLines.join("\n"),
          currentLabel,
          incomingLabel,
        });
      } else {
        sharedBuf.push(line);
        i++;
      }
    }
    flushShared();
    return { path: filePath, sections };
  }

  // Write user-chosen content back to disk. Used by ConflictEditor before
  // marking the file resolved.
  async writeFileContent(filePath: string, content: string): Promise<void> {
    const path = await import("path");
    const fsp = await import("fs/promises");
    await fsp.writeFile(path.join(this.repoPath, filePath), content, "utf8");
  }

  async rebaseContinue(): Promise<{ success: boolean; error?: string }> {
    try {
      // GIT_EDITOR=true keeps the rebase from opening an interactive editor for
      // the commit message — accept whatever git proposes.
      await this.git.env({ ...process.env, GIT_EDITOR: "true" }).raw(["rebase", "--continue"]);
      return { success: true };
    } catch (e) { return { success: false, error: String(e) }; }
  }
  async rebaseAbort(): Promise<{ success: boolean; error?: string }> {
    try { await this.git.raw(["rebase", "--abort"]); return { success: true }; }
    catch (e) { return { success: false, error: String(e) }; }
  }
  async rebaseSkip(): Promise<{ success: boolean; error?: string }> {
    try { await this.git.raw(["rebase", "--skip"]); return { success: true }; }
    catch (e) { return { success: false, error: String(e) }; }
  }
  async mergeContinue(): Promise<{ success: boolean; error?: string }> {
    try {
      // After all conflicts are staged, `git commit --no-edit` finalizes the
      // merge with the auto-generated MERGE_MSG.
      await this.git.env({ ...process.env, GIT_EDITOR: "true" }).raw(["commit", "--no-edit"]);
      return { success: true };
    } catch (e) { return { success: false, error: String(e) }; }
  }
  async mergeAbort(): Promise<{ success: boolean; error?: string }> {
    try { await this.git.raw(["merge", "--abort"]); return { success: true }; }
    catch (e) { return { success: false, error: String(e) }; }
  }

  async getCommitDiff(sha: string): Promise<string> {
    return this.git.raw(["show", "--stat", "-p", "--format=", sha]);
  }

  // A commit's parents never change, so the log already loaded answers most
  // lookups. An empty list is not kept: a shallow clone's boundary commit
  // reports no parents until the history is deepened.
  private readonly parentsBySha = new Map<string, string[]>();

  private rememberParents(sha: string, parents: string[]): void {
    if (parents.length > 0 && FULL_SHA_RE.test(sha)) this.parentsBySha.set(sha, parents);
  }

  /**
   * Parent SHAs for a commit. Merge commits have ≥ 2; everything else has ≤ 1.
   * Used to decide whether to compare against the first parent (merge view).
   */
  private async getParents(sha: string): Promise<string[]> {
    const known = this.parentsBySha.get(sha);
    if (known) return known;
    try {
      const out = await this.git.raw(["show", "-s", "--format=%P", sha]);
      const parents = out.trim().split(/\s+/).filter(Boolean);
      this.rememberParents(sha, parents);
      return parents;
    } catch {
      return [];
    }
  }

  async getCommitFileDiff(sha: string, filePath: string, opts: DiffViewOpts = {}): Promise<string> {
    try {
      const wd = diffViewFlags(opts);
      const parents = await this.getParents(sha);
      if (parents.length > 1) {
        // Merge commit — `git show` collapses to nothing by default. Diff the
        // first parent vs the merge so we see what mainline gained.
        return await this.git.raw([
          "diff",
          "--unified=5",
          ...wd,
          `${sha}^1`,
          sha,
          "--",
          filePath,
        ]);
      }
      return await this.git.raw([
        "show",
        "--format=",
        "--unified=5",
        ...wd,
        sha,
        "--",
        filePath,
      ]);
    } catch {
      return "";
    }
  }

  async getFileDiff(filePath: string, staged: boolean, opts: DiffViewOpts = {}): Promise<FileDiffResult> {
    try {
      const wd = diffViewFlags(opts);
      const args = staged
        ? ["diff", "--cached", "--unified=5", ...wd, "--", filePath]
        : ["diff", "--unified=5", ...wd, "--", filePath];
      const result = await this.git.raw(args);
      if (!result.trim()) {
        // Empty diff on a TRACKED file means no changes on this side (e.g.
        // everything was staged), or whitespace-only changes under -w —
        // dumping the whole file as +lines here would misread the state.
        // Let the viewer explain the empty state instead.
        const tracked = (await this.git.raw(["ls-files", "--", filePath])).trim();
        if (tracked) return { diff: "" };
        // Untracked: git diff is ALWAYS empty regardless of view flags, so
        // -w/word-diff must not suppress the synthetic preview — it's the
        // only view an untracked file has.
        return this.untrackedPreview(filePath, opts.fullUntracked === true);
      }
      return { diff: result };
    } catch {
      return { diff: "" };
    }
  }

  // Untracked file → synthetic all-+lines diff. Size-guarded: past
  // UNTRACKED_PREVIEW_MAX_BYTES only the first chunk is shown unless the user
  // explicitly asked for the whole file (`full`), and never past
  // UNTRACKED_LOAD_MAX_BYTES — materializing a whole huge file as split/mapped
  // strings is exactly the allocation pattern that OOM-kills the main process.
  private async untrackedPreview(filePath: string, full: boolean): Promise<FileDiffResult> {
    const fsp = await import("fs/promises");
    const abs = join(this.repoPath, filePath);
    const sizeBytes = (await fsp.stat(abs)).size;
    const fd = await fsp.open(abs, "r");
    try {
      const sniff = Buffer.alloc(Math.min(8192, sizeBytes));
      await fd.read(sniff, 0, sniff.length, 0);
      if (sniff.includes(0)) {
        return {
          diff: "",
          notice: { reason: "untracked-binary", sizeBytes, shownBytes: 0, truncated: false, canLoadFull: false },
        };
      }

      const wantFull = full && sizeBytes <= UNTRACKED_LOAD_MAX_BYTES;
      const readBytes = wantFull ? sizeBytes : Math.min(sizeBytes, UNTRACKED_PREVIEW_MAX_BYTES);
      const buf = Buffer.alloc(readBytes);
      await fd.read(buf, 0, readBytes, 0);
      let content = buf.toString("utf8");
      const truncated = readBytes < sizeBytes;
      if (truncated) {
        // Don't cut mid-line: drop the trailing partial line from the preview.
        const nl = content.lastIndexOf("\n");
        if (nl > 0) content = content.slice(0, nl);
      }
      const body = content.split("\n").map((l) => `+${l}`).join("\n");
      return {
        diff: `--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1 @@\n${body}`,
        notice: sizeBytes > UNTRACKED_PREVIEW_MAX_BYTES
          ? {
              reason: "untracked-large",
              sizeBytes,
              shownBytes: readBytes,
              truncated,
              canLoadFull: sizeBytes <= UNTRACKED_LOAD_MAX_BYTES,
            }
          : undefined,
      };
    } finally {
      await fd.close();
    }
  }

  // Probes ask git for an object that may not exist (an untracked file's
  // index entry, a new file in HEAD, a root commit's parent), so their
  // failures are anticipated and handled. rawProbe() registers the exact argv
  // before running; the outputHandler consumes the match and tags the record
  // `expected`, so the activity console shows a warning instead of a failure.
  // Keyed by argv with a count, so identical concurrent probes each consume
  // one registration and unrelated commands are never mis-tagged.
  private pendingProbes = new Map<string, number>();

  private consumeProbe(args: string[]): boolean {
    const key = args.join("\x1f");
    const n = this.pendingProbes.get(key);
    if (!n) return false;
    if (n === 1) this.pendingProbes.delete(key);
    else this.pendingProbes.set(key, n - 1);
    return true;
  }

  private rawProbe(args: string[]): Promise<string> {
    const key = args.join("\x1f");
    this.pendingProbes.set(key, (this.pendingProbes.get(key) ?? 0) + 1);
    return this.git.raw(args);
  }

  // Full old/new file contents behind a diff view. The renderer highlights
  // COMPLETE files and slices out the shown rows by line number — an excerpt
  // alone misrenders multi-line tokens (a block comment opened above the hunk,
  // or closed below it, paints the rest of the excerpt as comment).
  // A side that doesn't exist (new file, deleted file, root commit) is "".
  private async showOrEmpty(spec: string): Promise<string> {
    try { return await this.rawProbe(["show", spec]) } catch { return "" }
  }

  // Blob size WITHOUT materializing the content — lets the sources guard
  // reject oversized files before any full-file string exists. 0 when the
  // object is absent (new file, deleted file, root commit).
  private async blobSize(spec: string): Promise<number> {
    try {
      const out = await this.rawProbe(["cat-file", "-s", spec]);
      return parseInt(out.trim(), 10) || 0;
    } catch { return 0 }
  }

  // Both sides read fully into memory + a structured-clone copy over IPC, so
  // cap by the LARGER side before reading anything. Binary content is refused
  // after the (bounded) read — highlighting mangled bytes helps nobody.
  private guardSources(oldText: string, newText: string, sizeBytes: number): DiffSources {
    if (looksBinary(oldText) || looksBinary(newText)) {
      return { oldText: "", newText: "", skipped: { reason: "binary", sizeBytes, limitBytes: SOURCE_MAX_BYTES } }
    }
    return { oldText, newText }
  }

  async getFileDiffSources(filePath: string, staged: boolean): Promise<DiffSources> {
    // unstaged: old = index (:0:path), new = working tree
    // staged:   old = HEAD:path,      new = index (:0:path)
    const abs = join(this.repoPath, filePath)
    const index = () => this.showOrEmpty(`:0:${filePath}`)
    let oldSize: number
    let newSize: number
    if (staged) {
      [oldSize, newSize] = await Promise.all([
        this.blobSize(`HEAD:${filePath}`),
        this.blobSize(`:0:${filePath}`),
      ])
    } else {
      oldSize = await this.blobSize(`:0:${filePath}`)
      try { newSize = statSync(abs).size } catch { newSize = 0 }
    }
    const sizeBytes = Math.max(oldSize, newSize)
    if (sizeBytes > SOURCE_MAX_BYTES) {
      return { oldText: "", newText: "", skipped: { reason: "too-large", sizeBytes, limitBytes: SOURCE_MAX_BYTES } }
    }
    if (staged) {
      const [oldText, newText] = await Promise.all([this.showOrEmpty(`HEAD:${filePath}`), index()])
      return this.guardSources(oldText, newText, sizeBytes)
    }
    const [oldText, newText] = await Promise.all([
      index(),
      readFile(abs, "utf8").catch(() => ""), // deleted
    ])
    return this.guardSources(oldText, newText, sizeBytes)
  }

  async getCommitFileDiffSources(sha: string, filePath: string): Promise<DiffSources> {
    // Matches getCommitFileDiff: first parent vs the commit (merges included).
    const [oldSize, newSize] = await Promise.all([
      this.blobSize(`${sha}^1:${filePath}`),
      this.blobSize(`${sha}:${filePath}`),
    ])
    const sizeBytes = Math.max(oldSize, newSize)
    if (sizeBytes > SOURCE_MAX_BYTES) {
      return { oldText: "", newText: "", skipped: { reason: "too-large", sizeBytes, limitBytes: SOURCE_MAX_BYTES } }
    }
    const [oldText, newText] = await Promise.all([
      this.showOrEmpty(`${sha}^1:${filePath}`),
      this.showOrEmpty(`${sha}:${filePath}`),
    ])
    return this.guardSources(oldText, newText, sizeBytes)
  }

  async getCommitFiles(sha: string): Promise<FileChange[]> {
    const parents = await this.getParents(sha);
    // For a merge commit, the default diff-tree output is empty. Compare
    // against the first parent so the user sees exactly what this merge
    // brought into the destination branch.
    const args =
      parents.length > 1
        ? [
            "diff-tree",
            "--no-commit-id",
            "-r",
            "--name-status",
            `${sha}^1`,
            sha,
          ]
        : // --root: a root commit has no parent, and without it diff-tree prints nothing
          ["diff-tree", "--root", "--no-commit-id", "-r", "--name-status", sha];
    const raw = await this.git.raw(args);
    return raw
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [status, ...pathParts] = line.split("\t");
        return { path: pathParts.join("\t"), status: status.trim() };
      });
  }

  async getRemotes(): Promise<{ name: string; url: string }[]> {
    try {
      const raw = await this.git.raw(["remote", "-v"]);
      const remotesMap = new Map<string, string>();
      for (const line of raw.split("\n")) {
        const match = line.match(/^(\S+)\s+(.+?)\s+\((fetch|push)\)$/);
        if (match) remotesMap.set(match[1], match[2]);
      }
      return Array.from(remotesMap.entries()).map(([name, url]) => ({
        name,
        url,
      }));
    } catch {
      return [];
    }
  }

  // Checkout returns the same kinds as pull so the renderer can offer the
  // same autostash recovery.
  // Switch branches. With `autoFix` a dirty tree that would be overwritten is
  // stashed first and the stash is deliberately LEFT on the stack (popping onto
  // a different tree is exactly what git just refused to do); untracked files
  // in the way are set aside the same way. The result names the stash so the
  // UI can offer a one-click pop.
  async checkout(
    branch: string,
    opts: { autoFix?: boolean } = {},
  ): Promise<AutoFixResult> {
    return this.runAutoFix(`checkout ${branch}`, () => this.git.checkout(branch), {
      enabled: opts.autoFix ?? false,
      popAfter: false,
    });
  }

  // Stash → checkout. We deliberately don't pop on the destination branch —
  // popping risks conflicts on a different tree and surprises the user mid-
  // switch. The stash is named so the user can find it in the sidebar and
  // pop manually when they're ready.
  async checkoutAutostash(branch: string): Promise<{ success: boolean; error?: string; stashMessage?: string }> {
    const stashMsg = `autostash before checkout to ${branch}`;
    try {
      await this.git.raw(["stash", "push", "--include-untracked", "-m", stashMsg]);
    } catch (e) {
      return { success: false, error: `stash failed: ${String(e)}` };
    }
    try {
      await this.git.checkout(branch);
      return { success: true, stashMessage: stashMsg };
    } catch (e) {
      // Checkout failed after the stash — restore so the user isn't stranded.
      try { await this.git.raw(["stash", "pop"]); } catch { /* leave on stack */ }
      return { success: false, error: `checkout failed: ${String(e)}` };
    }
  }

  async stage(files: string[]): Promise<void> {
    await this.git.add(files);
  }

  // Absolute path of `.git/index.lock` for the *active* worktree. Resolved via
  // rev-parse rather than path.join(repoPath, '.git') because a linked worktree
  // keeps its index under .git/worktrees/<name>/ and `.git` is a file there.
  private async indexLockPath(): Promise<string> {
    const path = await import("path");
    try {
      const dir = (await this.git.raw(["rev-parse", "--absolute-git-dir"])).trim();
      if (dir) return path.join(dir, "index.lock");
    } catch {
      /* fall through to the conventional layout */
    }
    return path.join(this.repoPath, ".git", "index.lock");
  }

  // Delete a stale `.git/index.lock` left behind by a crashed git process.
  // ENOENT means someone already cleaned it up — treat that as success, since
  // the caller's goal (a usable index) is met. EPERM/EBUSY means a live process
  // still holds it, which is exactly when removing it would be unsafe.
  async removeIndexLock(): Promise<{ success: boolean; error?: string; path?: string }> {
    const fsp = await import("fs/promises");
    const lock = await this.indexLockPath();
    try {
      await fsp.unlink(lock);
      return { success: true, path: lock };
    } catch (e: unknown) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") return { success: true, path: lock };
      if (code === "EPERM" || code === "EACCES" || code === "EBUSY") {
        return {
          success: false,
          path: lock,
          error:
            "The lock file is still held by a running process. Close any other git client or terminal running git, then try again.",
        };
      }
      return { success: false, path: lock, error: String(e) };
    }
  }

  async unstage(files: string[]): Promise<void> {
    await this.git.reset(["HEAD", "--", ...files]);
  }

  // Revert tracked files back to HEAD. When `staged` is true we also drop the
  // index entries so a staged-and-modified file is fully thrown away in one go.
  async discardChanges(files: string[], opts: { staged: boolean }): Promise<void> {
    if (opts.staged) {
      await this.git.raw(["restore", "--staged", "--worktree", "--", ...files]);
    } else {
      await this.git.raw(["restore", "--worktree", "--", ...files]);
    }
  }

  // Untracked files aren't in git, so `restore` won't touch them — delete on disk.
  async discardUntracked(files: string[]): Promise<void> {
    const path = await import("path");
    const fsp = await import("fs/promises");
    await Promise.all(
      files.map((f) => fsp.rm(path.join(this.repoPath, f), { force: true, recursive: true })),
    );
  }

  // Two `-m` args become subject + blank line + body — the convention git
  // expects. Skipping `body` means a one-line commit.
  async commit(opts: CommitOpts): Promise<{ success: boolean; error?: string }> {
    const args = ["commit"];
    if (opts.noVerify) args.push("--no-verify");
    if (opts.signoff) args.push("--signoff");
    args.push("-m", opts.subject);
    if (opts.body && opts.body.trim()) args.push("-m", opts.body);
    try {
      await this.git.raw(args);
      return { success: true };
    } catch (e: unknown) {
      return { success: false, error: String(e) };
    }
  }

  // Streaming commit (or amend). Unlike `commit()`/`amendCommit()` — which call
  // simple-git and discard interleaved hook output — this runs `git commit` via
  // child_process.spawn so the full stdout+stderr of any pre-commit/commit-msg/
  // post-commit hooks is captured and pushed to the caller live via `onChunk`.
  //
  // stdout and stderr are separate OS pipes; we append in arrival order tagged
  // by stream. Perfect interleave ordering would need a pty (a native dep) — out
  // of scope. The buffer is capped to bound memory for pathological hooks.
  async commitStreaming(
    opts: CommitOpts & { author?: string; amend?: boolean },
    onChunk: (c: CommitStreamChunk) => void,
  ): Promise<CommitStreamResult> {
    const args = ["commit"];
    if (opts.amend) args.push("--amend");
    if (opts.noVerify) args.push("--no-verify");
    if (opts.signoff) args.push("--signoff");
    if (opts.author) args.push(`--author=${opts.author}`);
    args.push("-m", opts.subject);
    if (opts.body && opts.body.trim()) args.push("-m", opts.body);

    const hooksRan = !opts.noVerify;
    const MAX = 2_000_000; // ~2 MB; keep the tail (failures live at the end)
    let output = "";
    let truncated = false;
    const startedAt = Date.now();

    // The spawn path bypasses simple-git's outputHandler, so it logs its own
    // activity record (with a real exit code) when it settles.
    const logActivity = (exitCode: number | null) => {
      // Commits don't carry auth configs today, but route through the same
      // redaction so this path can never leak if that changes.
      const { args: safeArgs, secrets } = redactAuthArgs(args);
      this.onActivity?.({
        id: `${Date.now()}-${activitySeq++}`,
        repoPath: this.repoPath,
        args: safeArgs,
        output: scrubSecrets(output, secrets),
        failed: exitCode !== 0,
        kind: "write", // always a commit/amend
        exitCode,
        durationMs: Date.now() - startedAt,
        ts: startedAt,
      });
    };

    const append = (stream: "stdout" | "stderr", raw: string) => {
      const clean = raw.replace(ANSI_RE, "");
      output += clean;
      if (output.length > MAX && !truncated) {
        truncated = true;
        // Drop the head, keep the most-recent tail plus a marker.
        output = "…output truncated…\n" + output.slice(output.length - MAX);
      }
      onChunk({ stream, chunk: clean });
    };

    return new Promise<CommitStreamResult>((resolve) => {
      let settled = false;
      const done = (r: CommitStreamResult) => { if (!settled) { settled = true; resolve(r); } };

      let child;
      try {
        // GIT_TERMINAL_PROMPT=0 — never block on an interactive credential
        // prompt; GUI commits are non-interactive. Inherit PATH from the parent
        // (see the macOS GUI-PATH caveat in the design doc).
        child = spawn("git", args, {
          cwd: this.repoPath,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        });
      } catch (e: unknown) {
        const msg = String(e);
        append("stderr", msg + "\n");
        logActivity(null);
        done({ success: false, error: msg, output, exitCode: null, hooksRan });
        return;
      }

      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (d: string) => append("stdout", d));
      child.stderr?.on("data", (d: string) => append("stderr", d));

      // spawn error (e.g. `git` not on PATH) — surface it in the log too.
      child.on("error", (err: Error) => {
        append("stderr", `\n${String(err)}\n`);
        logActivity(null);
        done({ success: false, error: String(err), output, exitCode: null, hooksRan });
      });

      child.on("close", (code: number | null) => {
        const success = code === 0;
        logActivity(code);
        done({
          success,
          error: success ? undefined : `git commit exited with code ${code}`,
          output,
          exitCode: code,
          hooksRan,
        });
      });
    });
  }

  // Content-history search ("pickaxe"). Finds commits where the number of
  // occurrences of `query` changed (added or removed). Caller passes limit
  // so we cap result-set size — pickaxe scans the full history.
  async logPickaxe(query: string, limit: number): Promise<CommitNode[]> {
    if (!query.trim()) return [];
    const FS = "\x1f";
    try {
      const raw = await this.git.raw([
        "log",
        "--all",
        `-S${query}`,
        `--max-count=${limit}`,
        ...DECORATE_ARGS,
        `--format=COMMIT_SEP%n%H${FS}%P${FS}%an${FS}%ae${FS}%aI${FS}%D${FS}${TRAILER_FIELD}${FS}%s`,
      ]);
      return parseRawLog(raw);
    } catch {
      return [];
    }
  }

  // Amend HEAD. Whatever is staged gets folded in; author override lets users
  // correct a misattributed commit (`git commit --amend --author=…`).
  async amendCommit(opts: CommitOpts & { author?: string }): Promise<{ success: boolean; error?: string }> {
    const args = ["commit", "--amend"];
    if (opts.noVerify) args.push("--no-verify");
    if (opts.signoff) args.push("--signoff");
    if (opts.author) args.push(`--author=${opts.author}`);
    args.push("-m", opts.subject);
    if (opts.body && opts.body.trim()) args.push("-m", opts.body);
    try {
      await this.git.raw(args);
      return { success: true };
    } catch (e: unknown) {
      return { success: false, error: String(e) };
    }
  }

  // Change HEAD's author without touching its message. Only HEAD can be
  // amended this way — older commits need an interactive rebase.
  async setHeadAuthor(author: string): Promise<{ success: boolean; error?: string }> {
    try {
      await this.git.raw(["commit", "--amend", "--no-edit", `--author=${author}`]);
      return { success: true };
    } catch (e: unknown) {
      return { success: false, error: String(e) };
    }
  }

  // "Name <email>" for the HEAD commit — used to prefill the author-edit modal.
  async getHeadAuthor(): Promise<string> {
    try {
      const raw = await this.git.raw(["log", "-1", "--format=%an <%ae>", "HEAD"]);
      return raw.trim();
    } catch { return ""; }
  }

  // Full commit message (subject + body) for `sha` — defaults to HEAD. `%B`
  // gives the raw message including blank lines; `%s` would only give the
  // subject. Used by amend pre-fill (HEAD) and CommitDetail (any commit).
  async getCommitMessage(sha = "HEAD"): Promise<string> {
    try {
      const raw = await this.git.raw(["log", "-1", "--format=%B", sha]);
      return raw.replace(/\n$/, "");
    } catch {
      return "";
    }
  }

  // Promote a stash to a branch. Equivalent to `git stash branch <name>
  // stash@{<index>}` — creates the branch at the stash's base commit, applies
  // the stash, drops it from the list. Lets users turn ad-hoc WIP into real
  // branches without conflict-prone unstashing into HEAD.
  async stashBranch(name: string, index: number): Promise<{ success: boolean; error?: string }> {
    try {
      await this.git.raw(["stash", "branch", name, `stash@{${index}}`]);
      return { success: true };
    } catch (e: unknown) {
      return { success: false, error: String(e) };
    }
  }

  async stashSave(message?: string): Promise<void> {
    // `stash push -u` is the modern form and includes untracked files so a
    // quick "stash everything" from the toolbar doesn't leave new files behind.
    const args = ["stash", "push", "--include-untracked"];
    if (message) args.push("-m", message);
    await this.git.raw(args);
  }

  async stashPop(index: number): Promise<void> {
    await this.git.stash(["pop", `stash@{${index}}`]);
  }

  async stashDrop(index: number): Promise<void> {
    await this.git.stash(["drop", `stash@{${index}}`]);
  }

  async stashApply(index: number): Promise<void> {
    await this.git.stash(["apply", `stash@{${index}}`]);
  }

  async fetch(): Promise<void> {
    await this.git.raw([...this.getAuthConfigs(), "fetch", "--all", "--prune"]);
    await this.repairRemoteHead();
  }

  // Pruning a remote's default branch (e.g. a repo renamed master → main)
  // leaves refs/remotes/<remote>/HEAD pointing at a ref that no longer exists.
  // Git tolerates the dangle but every UI listing remote branches then shows a
  // phantom default. Cheap to detect locally; only re-queries the remote when
  // the symref is actually broken.
  private async repairRemoteHead(): Promise<void> {
    for (const remote of await this.listRemoteNames()) {
      try {
        const target = (
          await this.git.raw(["symbolic-ref", "-q", `refs/remotes/${remote}/HEAD`])
        ).trim();
        if (!target) continue;
        await this.git.raw(["rev-parse", "--verify", "--quiet", target]);
      } catch {
        // Missing or dangling symref — re-derive it from the remote.
        try {
          await this.git.raw([...this.getAuthConfigs(), "remote", "set-head", remote, "-a"]);
        } catch {
          // Remote unreachable or has no HEAD; a dangling symref is harmless.
        }
      }
    }
  }

  private async listRemoteNames(): Promise<string[]> {
    try {
      const raw = await this.git.raw(["remote"]);
      return raw.split("\n").map((l) => l.trim()).filter(Boolean);
    } catch {
      return [];
    }
  }

  // Pull with optional recovery hints. The renderer calls this twice when
  // needed: first as a probe, then with whichever recovery the user chose
  // (autostash for dirty trees; rebase|merge for diverged branches).
  //
  // Failure kinds the renderer can react to:
  //   'dirty'      → local modifications block merge → offer autostash retry
  //   'diverged'   → no merge strategy configured for divergent branches
  //   'untracked'  → untracked files would be overwritten → user must clear them
  //   'conflict'   → merge produced conflicts → user resolves manually
  //   'auth'       → credentials missing / rejected
  //   'unknown'    → anything else
  // `autoFix` routes the pull through autoFix(): a dirty tree is stashed,
  // untracked files in the way are set aside, the pull is retried, and the
  // stash is re-applied afterwards — every step reported back. `autoStash`
  // (git's own --autostash) is kept for callers that want git to do it.
  async pull(opts: { rebase?: boolean; autoStash?: boolean; ffOnly?: boolean; autoFix?: boolean } = {}): Promise<AutoFixResult> {
    // --prune so the fetch half of the pull drops tracking refs for branches
    // deleted upstream; otherwise they linger until someone fetches explicitly.
    const args = [...this.getAuthConfigs(), "pull", "--prune"];
    if (opts.ffOnly) args.push("--ff-only");
    else if (opts.rebase === true) args.push("--rebase");
    else if (opts.rebase === false) args.push("--no-rebase");
    if (opts.autoStash) args.push("--autostash");
    return this.runAutoFix("pull", () => this.git.raw(args), { enabled: opts.autoFix ?? false, popAfter: true });
  }

  // Update a local branch that is NOT checked out from its remote, without
  // touching the working tree or the current branch: `git fetch <remote>
  // <remoteBranch>:<localBranch>`. Without a leading `+` git only permits
  // fast-forwards for this refspec, so the branch can never lose commits.
  //
  // Failure kinds the renderer can react to:
  //   'not-ff'           → local branch has commits the remote doesn't
  //   'no-remote-branch' → no such branch on the remote
  //   'checked-out'      → branch is checked out (here or in a worktree);
  //                        callers should route that case to pull() instead
  async fastForwardBranch(branchName: string): Promise<{ success: boolean; error?: string; kind?: string }> {
    // Prefer the branch's configured upstream (it may live on a non-origin
    // remote or track a differently-named branch); fall back to origin/<name>.
    let remote = "origin";
    let remoteBranch = branchName;
    try {
      const up = (await this.git.raw(["rev-parse", "--abbrev-ref", `${branchName}@{upstream}`])).trim();
      const slash = up.indexOf("/");
      if (slash > 0) {
        remote = up.slice(0, slash);
        remoteBranch = up.slice(slash + 1);
      }
    } catch {
      // No upstream configured — origin/<branch> is the sensible guess.
    }
    try {
      await this.git.raw([...this.getAuthConfigs(), "fetch", remote, `${remoteBranch}:${branchName}`]);
      return { success: true };
    } catch (e: unknown) {
      const msg = String(e);
      const kind = /non-fast-forward|\[rejected\]/i.test(msg) ? "not-ff"
        : /couldn't find remote ref|no such ref/i.test(msg) ? "no-remote-branch"
        // Newer git: "…checked out at…"; older (before about 2.36): "Refusing to fetch into current branch".
        : /checked out|fetch into current branch/i.test(msg) ? "checked-out"
        : classifyPullError(msg);
      return { success: false, error: msg, kind };
    }
  }

  // `force` uses --force-with-lease (not --force): the push is refused if the
  // remote moved past what we last fetched, so it can't silently stomp work.
  async push(force = false): Promise<{ success: boolean; error?: string }> {
    const forceArgs = force ? ["--force-with-lease"] : [];
    try {
      try {
        await this.git.raw([...this.getAuthConfigs(), "push", ...forceArgs]);
      } catch (err: any) {
        // If push fails because of no upstream branch, try setting it automatically
        if (err.message && err.message.includes("has no upstream branch")) {
          const status = await this.getStatus();
          const currentBranch = status.branch;
          if (currentBranch) {
            await this.git.raw([
              ...this.getAuthConfigs(),
              "push",
              "-u",
              "origin",
              currentBranch,
              ...forceArgs,
            ]);
          } else {
            throw err;
          }
        } else {
          throw err;
        }
      }
      return { success: true };
    } catch (e: unknown) {
      return { success: false, error: String(e) };
    }
  }

  // Gerrit review push: HEAD:refs/for/<branch>[%options]. A separate code
  // path from push() on purpose — plain pushes must stay byte-identical for
  // non-Gerrit repos. Refspec building + error classification live in
  // gerrit-utils so they're testable without a repo.
  async pushForReview(
    opts: PushForReviewOptions,
  ): Promise<{ success: boolean; error?: string; kind?: ReviewPushErrorKind }> {
    try {
      await this.git.raw([
        ...this.getAuthConfigs(),
        "push",
        opts.remote,
        buildReviewRefspec(opts),
      ]);
      return { success: true };
    } catch (e: unknown) {
      const msg = String(e);
      return { success: false, error: msg, kind: classifyReviewPushError(msg) };
    }
  }

  // What to send Gerrit's create-ref API for a local branch/tag: the commit
  // it points at, plus the message when the tag is annotated (subject + body
  // only, so a signature block doesn't leak into the server-side tag).
  async gerritRefTarget(
    kind: GerritRefKind,
    name: string,
  ): Promise<{ revision: string; message?: string }> {
    const ref = kind === "branch" ? `refs/heads/${name}` : `refs/tags/${name}`;
    const revision = (await this.git.raw(["rev-parse", "--verify", `${ref}^{commit}`])).trim();
    if (kind === "branch") return { revision };
    const type = (await this.git.raw(["cat-file", "-t", ref])).trim();
    if (type !== "tag") return { revision };
    const subject = (await this.git.raw(["tag", "-l", "--format=%(contents:subject)", name])).trim();
    const body = (await this.git.raw(["tag", "-l", "--format=%(contents:body)", name])).trim();
    return { revision, message: (body ? `${subject}\n\n${body}` : subject) || name };
  }

  // After Gerrit created the ref, pull it back so local state matches what
  // a successful push would have left: a remote-tracking branch (+ upstream
  // if none was set) or the server's tag. The tag fetch is forced because an
  // annotated tag Gerrit authored is a different object than the local one
  // (same name, commit and message); the local tag would otherwise block
  // every later tag fetch with "would clobber existing tag".
  async syncCreatedGerritRef(remote: string, kind: GerritRefKind, name: string): Promise<void> {
    if (kind === "tag") {
      await this.git.raw([...this.getAuthConfigs(), "fetch", remote, `+refs/tags/${name}:refs/tags/${name}`]);
      return;
    }
    await this.git.raw([
      ...this.getAuthConfigs(),
      "fetch",
      remote,
      `refs/heads/${name}:refs/remotes/${remote}/${name}`,
    ]);
    const upstream = await this.git.raw(["config", "--get", `branch.${name}.merge`]).catch(() => "");
    if (!upstream.trim()) {
      await this.git.raw(["branch", `--set-upstream-to=${remote}/${name}`, name]);
    }
  }

  // Mirror the open changes into our namespace so the graph renders them as
  // real nodes: the current patchset as refs/gitgud/changes/<n> (always
  // walked in Gerrit mode) and every older patchset as
  // refs/gitgud/patchsets/<n>/<ps> (walked only in "all patch sets" mode).
  // The fetch authenticates exactly like push/pull (git config / cookiefile /
  // injected headers). Refs for changes no longer open — and patchsets that
  // have since become the current one — are pruned; the namespace is ours
  // alone, so pruning can't touch user refs.
  async syncGerritChangeRefs(
    remote: string,
    changes: ChangeRefSyncEntry[],
  ): Promise<{ success: boolean; error?: string; fetched: number; pruned: number }> {
    try {
      const specs = buildChangeRefFetchSpecs(changes);
      const keep = changeRefKeepSet(changes);

      // Prune first so abandoned/merged changes disappear even if the fetch
      // below fails (e.g. offline).
      let pruned = 0;
      for (const refname of await this.listGerritMirrorRefs()) {
        if (!keep.has(refname)) {
          await this.git.raw(["update-ref", "-d", refname]).catch(() => {});
          pruned++;
        }
      }

      if (specs.length > 0) {
        await this.git.raw([...this.getAuthConfigs(), "fetch", remote, ...specs]);
      }
      return { success: true, fetched: specs.length, pruned };
    } catch (e: unknown) {
      return { success: false, error: String(e), fetched: 0, pruned: 0 };
    }
  }

  // Remove every fetched change ref — called when Gerrit mode is disabled.
  async clearGerritChangeRefs(): Promise<number> {
    let removed = 0;
    for (const refname of await this.listGerritMirrorRefs()) {
      await this.git.raw(["update-ref", "-d", refname]).catch(() => {});
      removed++;
    }
    return removed;
  }

  private async listGerritMirrorRefs(): Promise<string[]> {
    const raw = await this.git
      .raw([
        "for-each-ref",
        "--format=%(refname)",
        CHANGE_REF_PREFIX.replace(/\/$/, ""),
        PATCHSET_REF_PREFIX.replace(/\/$/, ""),
      ])
      .catch(() => "");
    return raw.trim().split("\n").filter(Boolean);
  }

  async createBranch(name: string, startPoint?: string): Promise<void> {
    if (startPoint) {
      await this.git.checkoutBranch(name, startPoint);
    } else {
      await this.git.checkoutLocalBranch(name);
    }
  }

  async deleteBranch(name: string, force = false): Promise<void> {
    await this.git.branch([force ? "-D" : "-d", name]);
  }

  async renameBranch(oldName: string, newName: string): Promise<void> {
    await this.git.raw(["branch", "-m", oldName, newName]);
  }

  // A branch the remote already dropped (PR auto-delete, someone else's
  // cleanup) leaves a stale refs/remotes/<remote>/<branch> in every clone that
  // has not pruned since. Deleting it fails with "remote ref does not exist" —
  // git is right and no flag forces it through, because there is nothing there
  // to delete. Treat that error as proof the branch is gone and drop the stale
  // tracking ref locally instead. Lossless: a ref that really exists comes
  // straight back on the next fetch.
  async deleteRemoteBranch(remote: string, branch: string): Promise<{ alreadyGone: boolean }> {
    try {
      await this.git.raw([
        ...this.getAuthConfigs(),
        "push",
        remote,
        "--delete",
        branch,
      ]);
      return { alreadyGone: false };
    } catch (e: unknown) {
      if (!isMissingRemoteRef(String(e))) throw e;
      try {
        await this.git.raw(["update-ref", "-d", `refs/remotes/${remote}/${branch}`]);
      } catch {
        // No local tracking ref either — nothing left to clean up.
      }
      await this.repairRemoteHead();
      return { alreadyGone: true };
    }
  }

  async revert(sha: string): Promise<void> {
    await this.git.raw(["revert", "--no-edit", sha]);
  }

  // ── Multi-commit operations ───────────────────────────────────────────────
  // All take a flat list of SHAs (any order) selected in the graph.

  /**
   * Resolve SHAs into ancestry order (oldest → newest) along the current HEAD
   * and verify they form a contiguous, merge-free block. Squash and drop both
   * rewrite a single span of history, so a gap or a merge commit makes the
   * operation ambiguous — we reject those rather than guess.
   */
  private async resolveLinearRange(
    shas: string[],
  ): Promise<{ ordered: string[] } | { error: string }> {
    const unique = Array.from(new Set(shas));
    if (unique.length < 2) return { error: "Select at least two commits." };

    // Full ancestry of HEAD, newest → oldest.
    const revList = (await this.git.raw(["rev-list", "--topo-order", "HEAD"]))
      .trim()
      .split("\n")
      .filter(Boolean);
    const indexOf = new Map<string, number>();
    revList.forEach((sha, i) => indexOf.set(sha, i));

    for (const sha of unique) {
      if (!indexOf.has(sha))
        return { error: "All selected commits must be on the current branch." };
    }

    // Smallest index = newest; sort to oldest → newest.
    const ordered = [...unique].sort((a, b) => indexOf.get(b)! - indexOf.get(a)!);
    const idxs = ordered.map((s) => indexOf.get(s)!); // descending

    // Contiguous ⇔ the indices form an unbroken run.
    for (let i = 1; i < idxs.length; i++) {
      if (idxs[i] !== idxs[i - 1] - 1)
        return { error: "Selected commits must be adjacent in history (no gaps)." };
    }

    // No merge commits — squashing/dropping across a merge is unsafe.
    const meta = await this.git.raw(["show", "--no-patch", "--format=%H %P", ...ordered]);
    for (const line of meta.trim().split("\n")) {
      const segs = line.trim().split(/\s+/).filter(Boolean);
      if (segs.length > 2) return { error: "Cannot operate on a merge commit." };
    }

    return { ordered };
  }

  /** Sort arbitrary SHAs oldest → newest by commit date, walking no ancestry. */
  private async orderByDate(shas: string[]): Promise<string[]> {
    const unique = Array.from(new Set(shas));
    if (unique.length <= 1) return unique;
    const out = (
      await this.git.raw(["rev-list", "--no-walk=sorted", "--date-order", ...unique])
    )
      .trim()
      .split("\n")
      .filter(Boolean);
    return out.reverse(); // rev-list gives newest → oldest
  }

  /**
   * Squash a contiguous range into one commit carrying `message`.
   *
   * The squashed commit is built with `commit-tree` (its tree == the range's
   * final tree, parent == the range's base), so the squash itself can NEVER
   * conflict. Only replaying the commits *after* the range can conflict; when
   * it does the repo is left mid-rebase and `conflict: true` is returned so the
   * existing conflict-resolution UI takes over.
   */
  async squashCommits(
    shas: string[],
    message: string,
  ): Promise<{ success: boolean; error?: string; conflict?: boolean }> {
    const range = await this.resolveLinearRange(shas);
    if ("error" in range) return { success: false, error: range.error };
    const { ordered } = range;
    const oldest = ordered[0];
    const newest = ordered[ordered.length - 1];

    try {
      const tree = (await this.git.raw(["rev-parse", `${newest}^{tree}`])).trim();
      const squashed = (
        await this.git.raw(["commit-tree", tree, "-p", `${oldest}^`, "-m", message])
      ).trim();

      const head = (await this.git.revparse(["HEAD"])).trim();
      if (newest === head) {
        // Range ends at HEAD — just move the branch ref. Index + working tree
        // are left untouched (they already match `newest`'s tree).
        await this.git.raw(["reset", "--soft", squashed]);
      } else {
        // Replay the commits after the range onto the squashed commit.
        await this.git
          .env({ ...process.env, GIT_EDITOR: "true" })
          .raw(["rebase", "--onto", squashed, newest, await this.rebaseTarget(), "--autostash"]);
      }
      return { success: true };
    } catch (e: unknown) {
      const conflict = (await this.getConflictState()).inRebase;
      return { success: false, error: String(e), conflict };
    }
  }

  /**
   * What a history rewrite replays: the branch you are on, by name. Passing the
   * literal "HEAD" makes git rebase a detached HEAD and leave the branch where
   * it was, so the rewrite seemed to work until you switched away from it.
   */
  private async rebaseTarget(): Promise<string> {
    return (await this.git.raw(["branch", "--show-current"])).trim() || "HEAD";
  }

  /** Drop a contiguous range from history, replaying any later commits. */
  async dropCommits(
    shas: string[],
  ): Promise<{ success: boolean; error?: string; conflict?: boolean }> {
    const range = await this.resolveLinearRange(shas);
    if ("error" in range) return { success: false, error: range.error };
    const { ordered } = range;
    const oldest = ordered[0];
    const newest = ordered[ordered.length - 1];

    try {
      // rebase --onto <base> <newest>: replays (newest..HEAD] onto the range's
      // base, dropping the range. When newest === HEAD this resets to the base.
      await this.git
        .env({ ...process.env, GIT_EDITOR: "true" })
        .raw(["rebase", "--onto", `${oldest}^`, newest, await this.rebaseTarget(), "--autostash"]);
      return { success: true };
    } catch (e: unknown) {
      const conflict = (await this.getConflictState()).inRebase;
      return { success: false, error: String(e), conflict };
    }
  }

  /** Cherry-pick multiple commits onto the current branch, oldest → newest. */
  async cherryPickMany(
    shas: string[],
  ): Promise<{ success: boolean; error?: string }> {
    const ordered = await this.orderByDate(shas);
    if (ordered.length === 0) return { success: false, error: "No commits selected." };
    try {
      await this.git.raw(["cherry-pick", ...ordered]);
      return { success: true };
    } catch (e: unknown) {
      return { success: false, error: String(e) };
    }
  }

  /**
   * Combined diffstat for a contiguous range (oldest..newest, inclusive) —
   * powers the multi-select detail panel's "what changed" summary. Diffs the
   * oldest commit's parent against the newest so all range changes are counted.
   */
  async rangeStat(
    oldestSha: string,
    newestSha: string,
  ): Promise<{ files: number; insertions: number; deletions: number } | null> {
    try {
      const out = await this.git.raw(["diff", "--shortstat", `${oldestSha}^`, newestSha]);
      // e.g. " 3 files changed, 12 insertions(+), 4 deletions(-)"
      const files = /(\d+) files? changed/.exec(out)?.[1];
      const ins = /(\d+) insertions?\(\+\)/.exec(out)?.[1];
      const del = /(\d+) deletions?\(-\)/.exec(out)?.[1];
      return { files: Number(files ?? 0), insertions: Number(ins ?? 0), deletions: Number(del ?? 0) };
    } catch {
      return null;
    }
  }

  /** Revert multiple commits, newest → oldest (the conflict-minimising order). */
  async revertMany(
    shas: string[],
  ): Promise<{ success: boolean; error?: string }> {
    const ordered = await this.orderByDate(shas);
    if (ordered.length === 0) return { success: false, error: "No commits selected." };
    try {
      await this.git.raw(["revert", "--no-edit", ...ordered.reverse()]);
      return { success: true };
    } catch (e: unknown) {
      return { success: false, error: String(e) };
    }
  }

  /**
   * Single entry point for branch-pill drag-and-drop actions.
   *
   * - 'checkout': just check out target
   * - 'merge':    checkout target, merge source, restore (autostash)
   * - 'rebase':   checkout source, rebase --autostash onto target
   *
   * Errors (including merge conflicts) are returned as structured results, never thrown.
   */
  async runDragAction(
    source: string,
    target: string,
    action: "merge" | "rebase" | "checkout",
  ): Promise<{ success: boolean; error?: string; autoStashed?: boolean }> {
    if (action === "checkout") {
      try {
        await this.git.checkout(target);
        return { success: true };
      } catch (e) {
        return { success: false, error: String(e) };
      }
    }

    if (action === "rebase") {
      try {
        const status = await this.git.status();
        if (status.current !== source) {
          await this.git.checkout(source);
        }
        await this.git.raw(["rebase", "--autostash", target]);
        return { success: true };
      } catch (e) {
        return { success: false, error: String(e) };
      }
    }

    // action === 'merge': merge source INTO target, restore original branch
    let originalBranch: string | null = null;
    let autoStashed = false;
    try {
      const status = await this.git.status();
      originalBranch = status.current;
      if (!originalBranch) throw new Error("Not on a branch (detached HEAD).");

      if (status.files.length > 0) {
        await this.git.stash([
          "push",
          "--include-untracked",
          "-m",
          `git-gud: auto-stash before drag-merge ${source} → ${target}`,
        ]);
        autoStashed = true;
      }

      await this.git.checkout(target);
      await this.git.merge([source]);
      await this.git.checkout(originalBranch);
      return { success: true, autoStashed };
    } catch (e) {
      if (originalBranch) {
        try { await this.git.checkout(originalBranch); } catch { /* best-effort */ }
      }
      return { success: false, error: String(e), autoStashed };
    } finally {
      if (autoStashed) {
        try { await this.git.stash(["pop"]); } catch { /* stash stays if pop conflicts */ }
      }
    }
  }

  async merge(branch: string): Promise<void> {
    await this.git.merge([branch]);
  }

  /**
   * Merges the currently checked-out branch INTO the target branch,
   * then restores the original branch.
   *
   * Auto-stashes any uncommitted changes before switching branches and
   * always restores them when done (even on failure).
   */
  async mergeCurrentInto(
    targetBranch: string,
  ): Promise<{ success: boolean; error?: string; autoStashed?: boolean }> {
    let currentBranch: string | null = null;
    let autoStashed = false;
    try {
      const status = await this.git.status();
      currentBranch = status.current;
      if (!currentBranch) throw new Error("Not on a branch (detached HEAD).");

      // Auto-stash dirty working tree so checkout won't abort
      if (status.files.length > 0) {
        await this.git.stash([
          "push",
          "--include-untracked",
          "-m",
          `git-gud: auto-stash before merge into ${targetBranch}`,
        ]);
        autoStashed = true;
      }

      await this.git.checkout(targetBranch);
      await this.git.merge([currentBranch]);
      await this.git.checkout(currentBranch);
      return { success: true, autoStashed };
    } catch (e: unknown) {
      // Always try to restore original branch on failure
      if (currentBranch) {
        try { await this.git.checkout(currentBranch); } catch { /* best-effort */ }
      }
      return { success: false, error: String(e), autoStashed };
    } finally {
      // Always pop the auto-stash so changes aren't lost
      if (autoStashed) {
        try { await this.git.stash(["pop"]); } catch { /* stash stays if pop conflicts */ }
      }
    }
  }

  async cherryPick(sha: string): Promise<void> {
    await this.git.raw(["cherry-pick", sha]);
  }

  async reset(sha: string, mode: "soft" | "mixed" | "hard"): Promise<void> {
    await this.git.raw(["reset", `--${mode}`, sha]);
  }

  /**
   * The commits an interactive rebase from `sha` would replay: `sha` and every
   * commit after it on the current branch, newest first (graph order). A range
   * holding a merge is refused, because `rebase -i` would flatten it.
   */
  async getRebaseCommits(sha: string): Promise<{ commits?: RebaseCommitInfo[]; error?: string }> {
    const isRoot = !(await this.git.raw(["rev-list", "--parents", "-n", "1", sha])).trim().includes(" ");
    const range = isRoot ? ["HEAD"] : [`${sha}^..HEAD`];
    const merges = (await this.git.raw(["rev-list", "--merges", ...range])).trim();
    if (merges) return { error: "There is a merge commit after this one. Interactive rebase works on a straight run of commits." };
    const out = (await this.git.raw(["log", "--format=%H%x00%h%x00%s", ...range])).trim();
    const commits = out ? out.split("\n").map((line) => {
      const [sha, shortSha, message] = line.split("\0");
      return { sha: sha!, shortSha: shortSha!, message: message ?? "" };
    }) : [];
    if (!commits.some((c) => c.sha === sha)) return { error: "That commit is not on the current branch." };
    return { commits };
  }

  /**
   * Runs `git rebase -i` with the plan from the rebase dialog, `steps` newest
   * first as shown there. git is handed the todo through GIT_SEQUENCE_EDITOR, and
   * a reword picks a copy of the commit with the new message, so no editor ever
   * opens. On conflicts the repo is left mid-rebase and `conflict: true` lets
   * the conflict panel take over.
   */
  async interactiveRebase(steps: RebaseStep[]): Promise<{ success: boolean; error?: string; conflict?: boolean }> {
    const work = mkdtempSync(join(tmpdir(), "gitgud-rebase-"));
    try {
      const listed = await this.git.raw(["rev-list", "--max-count", String(steps.length), "HEAD"]);
      const branch = listed.split("\n").filter(Boolean);
      const plan = planRebase(branch, steps);
      if (plan.kind === "refuse") return { success: false, error: REBASE_REFUSALS[plan.reason] };
      const todo = await Promise.all(plan.oldestFirst.map((step) => this.rebaseTodoLine(step)));
      const todoFile = join(work, "todo");
      writeFileSync(todoFile, `${todo.join("\n")}\n`);
      // The sequence editor replaces git's todo with ours. It runs under this
      // process's own runtime, so it works the same on every platform.
      const editor = join(work, "sequence-editor.js");
      writeFileSync(editor, SEQUENCE_EDITOR);
      const oldest = branch.at(-1)!;
      const isRoot = !(await this.git.raw(["rev-list", "--parents", "-n", "1", oldest])).trim().includes(" ");
      await this.git
        .env({
          ...process.env,
          GIT_SEQUENCE_EDITOR: `"${process.execPath}" "${editor}"`,
          ELECTRON_RUN_AS_NODE: "1",
          GITGUD_REBASE_TODO: todoFile,
          GITGUD_REBASE_TIP: branch[0],
          GITGUD_REBASE_STALE: REBASE_REFUSALS.stale,
          GIT_EDITOR: "true",
        })
        .raw(["rebase", "-i", "--autostash", isRoot ? "--root" : `${oldest}^`]);
      return { success: true };
    } catch (e: unknown) {
      const conflict = (await this.getConflictState()).inRebase;
      return { success: false, error: String(e), conflict };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }

  private async rebaseTodoLine({ sha, action, message = "" }: RebaseStep): Promise<string> {
    if (action !== "reword") return `${action} ${sha}`;
    const text = message.trim();
    return `pick ${text === "" ? sha : await this.copyWithMessage(sha, text)}`;
  }

  private async copyWithMessage(sha: string, message: string): Promise<string> {
    const shown = await this.git.raw(["show", "-s", "--no-show-signature", "--date=raw", "--format=%T%x00%P%x00%an%x00%ae%x00%ad", sha]);
    const [tree = "", parents = "", name, email, date = ""] = shown.trimEnd().split("\0", 5);
    const signs = await this.git.raw(["config", "--type=bool", "--default=false", "--get", "commit.gpgsign"]);
    const author = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: `@${date}` };
    const copy = await simpleGit(this.repoPath)
      .env({ ...process.env, ...author })
      .raw([
        "commit-tree",
        tree,
        ...parents.split(" ").filter(Boolean).flatMap((parent) => ["-p", parent]),
        ...(signs.trim() === "true" ? ["-S"] : []),
        "-m",
        message,
      ]);
    return copy.trim();
  }

  async rebaseTo(sha: string): Promise<{ success: boolean; error?: string }> {
    try {
      // --autostash stashes dirty changes, rebases, then restores — built-in git behaviour
      await this.git.raw(["rebase", "--autostash", sha]);
      return { success: true };
    } catch (e: unknown) {
      return { success: false, error: String(e) };
    }
  }

  async createTag(name: string, sha: string): Promise<void> {
    await this.git.raw(["tag", name, sha]);
  }

  async deleteTag(name: string): Promise<void> {
    await this.git.raw(["tag", "-d", name]);
  }

  // Git has no native tag rename — recreate at the same target commit, then
  // delete the old ref. Annotated tags keep their message but get a fresh
  // tagger/date, and a GPG signature is NOT carried over (re-sign manually).
  // Create-before-delete order: a name collision aborts with the old tag intact.
  async renameTag(oldName: string, newName: string): Promise<void> {
    const type = (await this.git.raw(["tag", "-l", "--format=%(objecttype)", oldName])).trim();
    if (!type) throw new Error(`Tag "${oldName}" not found`);
    if (type === "tag") {
      // Annotated: subject/body via for-each-ref fields so a signed tag's
      // signature block doesn't leak into the new message.
      const subject = (await this.git.raw(["tag", "-l", "--format=%(contents:subject)", oldName])).trim();
      const body = (await this.git.raw(["tag", "-l", "--format=%(contents:body)", oldName])).trim();
      const message = body ? `${subject}\n\n${body}` : subject;
      await this.git.raw(["tag", "-a", newName, `${oldName}^{}`, "-m", message || newName]);
    } else {
      await this.git.raw(["tag", newName, `${oldName}^{}`]);
    }
    await this.git.raw(["tag", "-d", oldName]);
  }

  // Full refs/tags/ path on the wire so a branch with the same name can never
  // be pushed or deleted by accident.
  async pushTag(remote: string, name: string): Promise<void> {
    await this.git.raw([...this.getAuthConfigs(), "push", remote, `refs/tags/${name}`]);
  }

  // Unlike deleteRemoteBranch this never sees "remote ref does not exist":
  // git only raises that for a short refname it has to resolve remotely.
  // A fully-qualified delete of a missing ref exits 0 with nothing but
  // "warning: deleting a non-existent ref" on stderr, so a delete of an
  // already-gone tag would silently report success. Ask first instead.
  //
  // Nothing local is pruned either way. refs/tags/<name> is not a tracking
  // ref: it is the user's own tag, possibly one they created and have not
  // pushed yet, so deleting it here could destroy an object the remote never
  // had. The renderer points them at "Delete local tag" instead.
  async deleteRemoteTag(remote: string, name: string): Promise<{ alreadyGone: boolean }> {
    const listed = await this.git.raw([
      ...this.getAuthConfigs(),
      "ls-remote",
      "--tags",
      remote,
      `refs/tags/${name}`,
    ]);
    // Match the exact ref: `refs/tags/v1` must not be satisfied by `v1.1`,
    // and the peeled `refs/tags/v1^{}` line of an annotated tag is not it.
    const exists = listed
      .split("\n")
      .some((line) => line.split(/\s+/)[1] === `refs/tags/${name}`);
    if (!exists) return { alreadyGone: true };

    await this.git.raw([...this.getAuthConfigs(), "push", remote, "--delete", `refs/tags/${name}`]);
    return { alreadyGone: false };
  }

  async getWorktrees(): Promise<WorktreeInfo[]> {
    const raw = await this.git.raw(["worktree", "list", "--porcelain"]);
    const trees: WorktreeInfo[] = [];
    const blocks = raw.trim().split(/\n\n/);
    for (const block of blocks) {
      const lines = block.trim().split("\n");
      const worktree: Partial<WorktreeInfo> = {};
      for (const line of lines) {
        if (line.startsWith("worktree ")) worktree.path = line.slice(9);
        if (line.startsWith("HEAD ")) worktree.sha = line.slice(5);
        if (line.startsWith("branch "))
          worktree.branch = line.slice(7).replace("refs/heads/", "");
        if (line === "bare") worktree.branch = "(bare)";
      }
      if (worktree.path) {
        trees.push({
          path: worktree.path,
          branch: worktree.branch || "detached HEAD",
          sha: worktree.sha || "",
          isMain: trees.length === 0,
        });
      }
    }
    return trees;
  }

  // Add a worktree at `path` for `branch`. If the branch already exists it is
  // checked out into the new worktree; otherwise a new branch is created
  // (`-b`). Returns a structured result so the renderer can surface failures
  // instead of silently no-op'ing. (`path` shadows the imported path module
  // here, so directory math is done with string ops.)
  async addWorktree(
    path: string,
    branch: string,
  ): Promise<{ success: boolean; error?: string }> {
    try {
      // git creates the leaf worktree dir but not always intermediate parents
      // (e.g. a fresh `‹project›.worktrees/`), so ensure the parent exists.
      // Both separators: Windows paths arrive with `\`.
      const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
      if (slash > 0) {
        const fsp = await import("fs/promises");
        await fsp.mkdir(path.slice(0, slash), { recursive: true }).catch(() => {});
      }

      // Does the branch already exist locally? `branch --list` prints the
      // branch when it exists and nothing otherwise, exiting 0 either way — more
      // reliable than relying on `show-ref --quiet`'s exit code through simple-git.
      const listed = (await this.git.raw(["branch", "--list", branch])).trim();
      const exists = listed.length > 0;

      const args = exists
        ? ["worktree", "add", path, branch]
        : ["worktree", "add", "-b", branch, path];
      await this.git.raw(args);
      return { success: true };
    } catch (e: unknown) {
      return { success: false, error: String(e) };
    }
  }

  // Plain `worktree remove` refuses a worktree with local modifications,
  // untracked files, submodules, or a lock. `force` adds --force (twice, which
  // git requires to remove a dirty/locked tree). Returns a structured result so
  // the renderer can offer to retry with force instead of failing silently.
  async removeWorktree(
    path: string,
    force = false,
  ): Promise<{ success: boolean; error?: string }> {
    try {
      const args = ["worktree", "remove"];
      // git needs --force passed twice to remove a dirty AND locked worktree.
      if (force) args.push("--force", "--force");
      args.push(path);
      await this.git.raw(args);
      return { success: true };
    } catch (e: unknown) {
      return { success: false, error: String(e) };
    }
  }

  async bisectStart(): Promise<void> {
    await this.git.raw(["bisect", "start"]);
  }

  async bisectGood(sha?: string): Promise<string> {
    const args = ["bisect", "good"];
    if (sha) args.push(sha);
    return this.git.raw(args);
  }

  async bisectBad(sha?: string): Promise<string> {
    const args = ["bisect", "bad"];
    if (sha) args.push(sha);
    return this.git.raw(args);
  }

  async bisectReset(): Promise<void> {
    await this.git.raw(["bisect", "reset"]);
  }

  async formatPatch(sha: string): Promise<string> {
    return this.git.raw(["format-patch", "-1", "--stdout", sha]);
  }

  /** Absolute path of the repo root — used to anchor save dialogs. */
  getRepoPath(): string {
    return this.repoPath;
  }

  /**
   * Build a unified diff patch from selected working-tree files.
   *
   * `tracked`   — files known to git (staged and/or unstaged). `git diff HEAD`
   *               captures both index and worktree changes vs the last commit.
   * `untracked` — brand-new files. They aren't in HEAD or the index, so we
   *               mark them intent-to-add (`add -N`) just long enough for them
   *               to appear in the diff as new-file additions, then undo that
   *               with `reset` in a finally so the user's index is left as-is.
   */
  async buildWorkingPatch(
    tracked: string[],
    untracked: string[],
  ): Promise<string> {
    const all = [...new Set([...tracked, ...untracked])];
    if (all.length === 0) return "";

    const marked: string[] = [];
    try {
      if (untracked.length > 0) {
        await this.git.raw(["add", "-N", "--", ...untracked]);
        marked.push(...untracked);
      }
      try {
        return await this.git.raw(["diff", "HEAD", "--", ...all]);
      } catch {
        // No HEAD yet (unborn branch / empty repo) — diff worktree vs index.
        return await this.git.raw(["diff", "--", ...all]);
      }
    } finally {
      if (marked.length > 0) {
        // Drop the intent-to-add markers we added. Best-effort: if this fails
        // the files simply remain staged-as-new, which the user can unstage.
        try {
          await this.git.raw(["reset", "--quiet", "--", ...marked]);
        } catch {
          /* ignore — non-fatal */
        }
      }
    }
  }

  async applyPatch(
    patchContent: string,
    opts: { reverse?: boolean; cached?: boolean; ignoreWhitespace?: boolean } = {},
  ): Promise<void> {
    // Write to temp file and apply
    const { writeFileSync, unlinkSync } = await import("fs");
    const { tmpdir } = await import("os");
    const { join } = await import("path");
    const tmpFile = join(tmpdir(), `git-patch-${Date.now()}.patch`);
    writeFileSync(tmpFile, patchContent);
    try {
      const args = ["apply", "--recount"];
      if (opts.cached) args.push("--cached");
      if (opts.reverse) args.push("--reverse");
      // For hunks built from a `diff -w` view: context/removed lines may
      // differ from the target by whitespace only — match them loosely.
      if (opts.ignoreWhitespace) args.push("--ignore-whitespace");
      args.push(tmpFile);
      await this.git.raw(args);
    } catch (err) {
      console.error("applyPatch failed:", err, "Patch was:", patchContent);
      throw err;
    } finally {
      unlinkSync(tmpFile);
    }
  }

  async getChanges(limit = 40): Promise<ChangeSummary[]> {
    return readChanges((args) => this.git.raw(args), limit);
  }

  async getChangeFacts(id: string): Promise<ChangeFacts | null> {
    return readChangeFacts((args) => this.git.raw(args), id);
  }

  async getReflog(limit = 100): Promise<CommitNode[]> {
    const FS = "\x1f";
    const raw = await this.git.raw([
      "reflog",
      `--format=COMMIT_SEP%n%H${FS}%P${FS}%an${FS}%ae${FS}%aI${FS}%gD${FS}${TRAILER_FIELD}${FS}%gs`,
      `-n${limit}`,
    ]);
    return parseRawLog(raw);
  }

  // Reset HEAD (and the working tree) back to a reflog entry — the recovery
  // path after a bad reset/rebase. Discards anything committed after `sha`.
  async restoreFromReflog(sha: string): Promise<{ success: boolean; error?: string }> {
    try {
      await this.git.raw(["reset", "--hard", sha]);
      return { success: true };
    } catch (e: unknown) {
      return { success: false, error: String(e) };
    }
  }

  // Dry-run `git clean` — the paths that WOULD be removed, for the Clean modal's
  // preview. `dirs` adds -d (untracked directories); `ignored` adds -x.
  async cleanPreview(opts: { dirs: boolean; ignored: boolean }): Promise<string[]> {
    const args = ["clean", "-n"];
    if (opts.dirs) args.push("-d");
    if (opts.ignored) args.push("-x");
    try {
      const raw = await this.git.raw(args);
      return raw
        .split("\n")
        .map((l) => l.replace(/^Would remove /, "").trim())
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  // Remove exactly the given paths. The scope flags (-d/-x) are passed so that
  // selected directories / ignored files actually get removed; `-- <paths>`
  // scopes the operation to the user's checked selection only.
  async clean(
    paths: string[],
    opts: { dirs: boolean; ignored: boolean },
  ): Promise<{ success: boolean; error?: string }> {
    if (paths.length === 0) return { success: true };
    const args = ["clean", "-f"];
    if (opts.dirs) args.push("-d");
    if (opts.ignored) args.push("-x");
    args.push("--", ...paths);
    try {
      await this.git.raw(args);
      return { success: true };
    } catch (e: unknown) {
      return { success: false, error: String(e) };
    }
  }

  // ── Config / rerere ────────────────────────────────────────────────────────
  async getConfig(key: string): Promise<string> {
    try {
      return (await this.git.raw(["config", "--get", key])).trim();
    } catch {
      return ""; // unset → git exits non-zero
    }
  }

  async setConfig(key: string, value: string): Promise<{ success: boolean; error?: string }> {
    try {
      await this.git.raw(["config", key, value]);
      return { success: true };
    } catch (e: unknown) {
      return { success: false, error: String(e) };
    }
  }

  // Files rerere is tracking in the current operation (i.e. ones it recorded /
  // auto-applied a resolution for). Empty when rerere is off or idle.
  async rerereStatus(): Promise<string[]> {
    try {
      const raw = await this.git.raw(["rerere", "status"]);
      return raw.split("\n").map((s) => s.trim()).filter(Boolean);
    } catch {
      return [];
    }
  }

  async rerereForget(path: string): Promise<{ success: boolean; error?: string }> {
    try {
      await this.git.raw(["rerere", "forget", path]);
      return { success: true };
    } catch (e: unknown) {
      return { success: false, error: String(e) };
    }
  }

  // ── Auto-fix runner ───────────────────────────────────────────────────────
  // Runs `run` and, when git refuses because the working tree is in the way,
  // clears the blocker in the safest reversible way and retries:
  //
  //   'dirty'      → `stash push` (tracked changes only)
  //   'untracked'  → `stash push -u -- <exactly the files git named>`
  //
  // Afterwards the stashes are popped in reverse order (unless `popAfter` is
  // false, e.g. checkout). A pop that conflicts leaves git's own conflict
  // state behind for the panel and keeps the stash entry; a pop that is
  // refused (untracked file now exists) keeps the stash too. If the operation
  // itself fails for any other reason after stashing, the stashes are popped
  // to restore the tree exactly as it was. Nothing is ever dropped.
  //
  // `enabled: false` still normalises the result shape (kind/steps) but never
  // touches the tree — the renderer then falls back to prompting.
  async autoFix(
    label: string,
    op: AutoFixOp,
    opts: { enabled?: boolean; popAfter?: boolean } = {},
  ): Promise<AutoFixResult> {
    // Explicit dispatch (no `this[op.method]`) keeps the remotely reachable
    // surface to exactly these five operations.
    const run = async (): Promise<void> => {
      switch (op.method) {
        case "merge": return this.merge(op.args[0]);
        case "cherryPick": return this.cherryPick(op.args[0]);
        case "revert": return this.revert(op.args[0]);
        case "cherryPickMany": { const r = await this.cherryPickMany(op.args[0]); if (!r.success) throw new Error(r.error ?? "cherry-pick failed"); return; }
        case "revertMany": { const r = await this.revertMany(op.args[0]); if (!r.success) throw new Error(r.error ?? "revert failed"); return; }
      }
    };
    return this.runAutoFix(label, run, opts);
  }

  private async runAutoFix(
    label: string,
    run: () => Promise<unknown>,
    opts: { enabled?: boolean; popAfter?: boolean } = {},
  ): Promise<AutoFixResult> {
    const enabled = opts.enabled ?? true;
    const popAfter = opts.popAfter ?? true;
    const steps: string[] = [];
    const stashes: string[] = [];
    const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

    // simple-git only rejects when git exits non-zero AND wrote to stderr; a
    // conflicted `stash pop` reports on stdout, so never trust the promise —
    // verify against the stash list and the unmerged paths instead.
    const pop = async (): Promise<"applied" | "conflict" | "refused"> => {
      const before = (await this.git.stashList()).total;
      try { await this.git.raw(["stash", "pop"]); } catch { /* verified below */ }
      if ((await this.getConflictState()).inStashApply) return "conflict";
      const after = (await this.git.stashList()).total;
      return after < before ? "applied" : "refused";
    };
    const restore = async () => {
      // Pop newest first so the tree ends up exactly as before we started.
      for (let i = stashes.length - 1; i >= 0; i--) {
        if ((await pop()) !== "applied") return false;
      }
      return true;
    };

    for (let attempt = 0; ; attempt++) {
      try {
        await run();
        // Same simple-git caveat: a merge/pull that stopped on conflicts can
        // resolve normally. If git is now paused, that is a conflict result.
        const paused = (await this.getConflictState()).op;
        if (paused !== undefined) {
          const kept = stashes[stashes.length - 1];
          if (kept) steps.push(`Kept your changes in stash "${kept}" — pop it once the ${paused} is finished`);
          return { success: false, error: `${label} stopped on conflicts`, kind: "conflict", autoFixed: stashes.length > 0, steps, stashKept: kept, conflict: true };
        }
        break;
      } catch (e: unknown) {
        const msg = String(e);
        const kind = classifyPullError(msg);
        // Paused on conflicts: the operation is now the conflict panel's job.
        // Keep any stash we made — popping onto a conflicted tree would make
        // it worse — and tell the caller where it is. (An operation refused
        // because a *previous* one is still paused is not a new conflict.)
        if (kind !== "in-progress" && (kind === "conflict" || (await this.getConflictState()).op !== undefined)) {
          const kept = stashes[stashes.length - 1];
          if (kept) steps.push(`Kept your changes in stash "${kept}" — pop it once the ${label.split(" ")[0]} is finished`);
          return { success: false, error: msg, kind: "conflict", autoFixed: stashes.length > 0, steps, stashKept: kept, conflict: true };
        }
        const fixable = enabled && attempt < 2 && (kind === "dirty" || kind === "untracked");
        if (!fixable) {
          if (stashes.length > 0) steps.push((await restore()) ? "Restored your changes" : "Could not restore your stash automatically — it is still on the stash stack");
          return { success: false, error: msg, kind, autoFixed: false, steps };
        }
        if (kind === "dirty") {
          const st = await this.git.status();
          const n = st.files.filter((f) => f.working_dir !== "?" && f.index !== "?").length;
          const stashMsg = `git-gud: autostash before ${label}`;
          try { await this.git.raw(["stash", "push", "-m", stashMsg]); }
          catch (se) { return { success: false, error: `stash failed: ${String(se)}`, kind, autoFixed: false, steps }; }
          stashes.push(stashMsg);
          steps.push(`Stashed ${plural(n, "changed file")}`);
        } else {
          const files = parseOverwrittenFiles(msg);
          if (files.length === 0) return { success: false, error: msg, kind, autoFixed: false, steps };
          const stashMsg = `git-gud: untracked files set aside before ${label}`;
          try { await this.git.raw(["stash", "push", "--include-untracked", "-m", stashMsg, "--", ...files]); }
          catch (se) { return { success: false, error: `stash failed: ${String(se)}`, kind, autoFixed: false, steps }; }
          stashes.push(stashMsg);
          const shown = files.slice(0, 3).join(", ") + (files.length > 3 ? ` +${files.length - 3} more` : "");
          steps.push(`Set aside ${plural(files.length, "untracked file")} (${shown})`);
        }
      }
    }

    // Success. Re-apply (or deliberately keep) what we stashed.
    steps.push(`${label[0].toUpperCase()}${label.slice(1)} succeeded`);
    let stashKept: string | undefined;
    let conflict = false;
    if (stashes.length > 0) {
      if (!popAfter) {
        stashKept = stashes[stashes.length - 1];
        steps.push(stashes.length > 1
          ? `Kept ${stashes.length} stashes — re-apply them when you are ready`
          : `Kept your changes in a stash — re-apply them when you are ready`);
      } else {
        for (let i = stashes.length - 1; i >= 0; i--) {
          const outcome = await pop();
          if (outcome === "applied") { steps.push("Re-applied your changes"); continue; }
          stashKept = stashes[i];
          conflict = outcome === "conflict";
          steps.push(conflict
            ? "Re-applying your changes hit conflicts — resolve them in the conflict panel (the stash is kept)"
            : `Could not re-apply "${stashes[i]}" — it is kept on the stash stack`);
          break; // don't pile more stashes onto a conflicted tree
        }
      }
    }
    return { success: true, autoFixed: stashes.length > 0, steps, stashKept, conflict };
  }
}

// ── Line counts ───────────────────────────────────────────────────────────────
type LineCounts = Map<string, { add: number; del: number }>;

// `git diff --numstat -z`: "add\tdel\tpath\0", and for a rename
// "add\tdel\t\0old\0new\0". Without -z a rename reads "old => new" and a
// non-ASCII path is quoted, so neither matches the path git status gives.
// Binary files count as "-".
function parseNumstat(raw: string): LineCounts {
  const counts: LineCounts = new Map();
  const fields = raw.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(fields[i]);
    if (!m) continue;
    const path = m[3] || fields[(i += 2)];
    counts.set(path, { add: Number(m[1]) || 0, del: Number(m[2]) || 0 });
  }
  return counts;
}

// ── Conflict state ────────────────────────────────────────────────────────────
function conflictStateFrom(controlFiles: ReadonlySet<ControlFile>, conflictedFiles: string[]): ConflictState {
  const inMerge = controlFiles.has("MERGE_HEAD");
  const rebaseMerge = controlFiles.has("rebase-merge");
  const rebaseApply = controlFiles.has("rebase-apply");
  const inRebase = rebaseMerge || rebaseApply;
  const rebaseKind = rebaseMerge ? "merge" : rebaseApply ? "apply" : undefined;
  // A rebase (merge backend) replays commits via the sequencer, so
  // CHERRY_PICK_HEAD can exist while rebasing — the rebase owns the flow.
  const inCherryPick = controlFiles.has("CHERRY_PICK_HEAD") && !inRebase;
  const inRevert = controlFiles.has("REVERT_HEAD") && !inRebase;
  // Unmerged paths also reveal the sentinel-less case: a conflicted
  // `stash pop/apply` leaves 'U' entries with no MERGE_HEAD.
  const inStashApply = !inMerge && !inRebase && !inCherryPick && !inRevert && conflictedFiles.length > 0;

  const op: ConflictOp | undefined =
    inRebase ? "rebase"
    : inMerge ? "merge"
    : inCherryPick ? "cherry-pick"
    : inRevert ? "revert"
    : inStashApply ? "stash"
    : undefined;
  return { inMerge, inRebase, rebaseKind, inCherryPick, inRevert, inStashApply, op, conflictedFiles };
}

// ── Stale index.lock detector ─────────────────────────────────────────────────
// git refuses to touch the index while `.git/index.lock` exists, and a crashed
// process leaves one behind for good. Matching the message lets the UI offer a
// one-click cleanup instead of dead-ending the user in a terminal.
//   fatal: Unable to create '/repo/.git/index.lock': File exists.
// Windows produces the same text with backslashes; a linked worktree's lock
// lives under .git/worktrees/<name>/, hence the loose prefix.
const INDEX_LOCK_RE = /Unable to create '.*[\\/]index\.lock': File exists/i;

export function isIndexLockError(msg: unknown): boolean {
  return INDEX_LOCK_RE.test(String(msg));
}

// ── Pull error classifier ─────────────────────────────────────────────────────
// Maps git's stderr output to a coarse "kind" so the renderer can offer
// targeted recovery. Patterns are conservative — anything we can't classify
// falls back to 'unknown' and the user sees the raw error.
// Kinds the renderer (and autoFix) react to:
//   'dirty'       tracked changes would be overwritten → stash + retry
//   'untracked'   untracked files would be overwritten → set aside + retry
//   'in-progress' another merge/rebase/cherry-pick/revert is paused → finish it
//   'conflict'    the operation stopped on conflicts → conflict panel
//   'diverged' / 'not-ff' / 'auth' / 'unknown'
export function classifyPullError(msg: string): string {
  if (/not possible to fast-forward/i.test(msg)) return "not-ff";
  if (/your local changes (to the following files )?would be overwritten/i.test(msg)) return "dirty";
  if (/please commit your changes or stash them before you (merge|rebase|pull|switch)/i.test(msg)) return "dirty";
  if (/cannot (pull with rebase|rebase|cherry-pick|revert|merge): you have (unstaged|uncommitted) changes/i.test(msg)) return "dirty";
  if (/(index|working tree) contains uncommitted changes/i.test(msg)) return "dirty";
  // git's refusal, not the "Pulling without specifying how to reconcile divergent branches is
  // discouraged" warning that git 2.27 to 2.33 print on every pull, even one that fast-forwards.
  if (/need to specify how to reconcile|you have divergent branches/i.test(msg)) return "diverged";
  if (/untracked working tree files? would be overwritten/i.test(msg)) return "untracked";
  if (/you have not concluded your merge|MERGE_HEAD exists|already in progress|in the middle of a|rebase.*in progress|Exiting because of an unresolved conflict|unmerged files/i.test(msg)) return "in-progress";
  if (/conflict.*merge|automatic merge failed|fix conflicts and then commit|CONFLICT \(|could not apply|after resolving the conflicts|could not revert|Resolve all conflicts manually/i.test(msg)) return "conflict";
  if (/could not read username|authentication failed|terminal prompts disabled/i.test(msg)) return "auth";
  return "unknown";
}

// Pull the file list out of git's "would be overwritten by <op>:" refusal.
// Git prints one path per line, tab-indented, terminated by a blank line or
// the "Please …" / "Aborting" trailer. Exported for tests.
export function parseOverwrittenFiles(msg: string): string[] {
  const lines = msg.split(/\r?\n/);
  const files: string[] = [];
  let collecting = false;
  for (const raw of lines) {
    if (/would be overwritten by/i.test(raw)) { collecting = true; continue; }
    if (!collecting) continue;
    if (/^[\t ]+\S/.test(raw)) { files.push(raw.trim()); continue; }
    collecting = false;
  }
  return Array.from(new Set(files));
}

// ── Stale remote-ref detector ─────────────────────────────────────────────────
// `git push <remote> --delete <branch>` when the branch is already gone:
//   error: unable to delete 'foo': remote ref does not exist
// Narrow on purpose — every other push failure must stay a real error.
export function isMissingRemoteRef(msg: string): boolean {
  return /remote ref does not exist/i.test(msg);
}

// ── Raw log parser ────────────────────────────────────────────────────────────
// Exported for tests.
export function parseRawLog(raw: string): CommitNode[] {
  const FS = "\x1f";
  const commits: CommitNode[] = [];

  for (const block of raw.split("COMMIT_SEP\n")) {
    // Fields: sha \x1f parents \x1f author \x1f email \x1f date \x1f refs
    //         \x1f change-id trailer \x1f message
    const parts = block.split(FS);
    const sha = parts[0]?.trim() || "";
    if (!sha || sha.length < 7) continue;

    const parents = (parts[1] ?? "").split(/\s+/).filter(Boolean);
    const author   = parts[2]?.trim() || "";
    const email    = parts[3]?.trim() || "";
    const date     = parts[4]?.trim() || "";
    const changeId = parseChangeIdField(parts[6] ?? "");
    const message  = parts.slice(7).join(FS).trim();

    // Stash internals: parent2/parent3 of a stash commit ("index on …",
    // "untracked files on …") get walked by --topo-order and show up as
    // ghost nodes. The stash top itself stays — graph renders it as a
    // dotted stash node and the sidebar links into it.
    if (
      /^index on /.test(message) ||
      /^untracked files on /.test(message)
    ) {
      continue;
    }

    // Parse refs: e.g. "HEAD -> main, origin/main, tag: v1.0"
    const refs = (parts[5] ?? "").split(",").map((ref) => ref.trim()).filter(Boolean)
      .flatMap((ref) => (ref.startsWith("HEAD -> ") ? ["HEAD", ref.slice("HEAD -> ".length)] : [ref]));

    commits.push({
      sha,
      shortSha: sha.slice(0, 7),
      message,
      author,
      email,
      date,
      timestamp: date ? new Date(date).getTime() : 0,
      parents,
      refs,
      ...(changeId ? { changeId } : {}),
    });
  }

  return commits;
}

// Reduce the raw trailer-field value to a single Change-Id. Rebases can leave
// several Change-Id trailers on one commit — Gerrit honors the last. A git
// too old for `%(trailers:key=…)` echoes the format specifier literally;
// treat that (or anything not shaped like a Change-Id) as absent.
export function parseChangeIdField(field: string): string | undefined {
  return /(?:^|\s)(I[0-9a-fA-F]{8,40})\s*$/.exec(field)?.[1];
}
