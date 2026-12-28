import {
  COMMIT_FORMAT,
  type ChangeFacts,
  type ChangeSummary,
  type CommitFacts,
  type NamedCommits,
  REFLOG_FORMAT,
  type RefMove,
  changesIn,
  mergedName,
  parseCommits,
  parseReflog,
  tipBefore,
} from "./peer-protocol";

export type Git = (args: string[]) => Promise<string>;

type Trunk = ChangeFacts["trunk"];

const REFLOG_DEPTH = "1000";
const MOST_COMMITS = 100;
const MOST_CHANGED_LINES = 300;
const CONTEXT = 5;
const SOURCES = 500;
const ANY_BRANCH = ["refs/heads", "refs/remotes"];
const SHORT_NAME = "--format=%(refname:short)";
const NOBODY: NamedCommits = { name: "", commits: [] };
const NO_TRUNK: Trunk = { name: "", sha: "", fork: "" };
const TRUNKS = ["main", "master"];
const EVERY_LOG = [...TRUNKS.map((name) => `--glob=refs/remotes/origin/${name.slice(0, -1)}[${name.slice(-1)}]`), "--exclude=refs/remotes/*", "--exclude=refs/tags/*", "--all"];
const REFLOG = ["log", "-g", ...EVERY_LOG, "--date=raw", "--no-show-signature", `--format=${REFLOG_FORMAT}`, "-n", REFLOG_DEPTH];
const COMMITS = ["log", "--no-show-signature", `--format=${COMMIT_FORMAT}`, "-n"];
const OWN_LINE = ["--topo-order", "--first-parent"];
const COUNTED = ["log", ...OWN_LINE, "--format=", "--numstat", "-n", String(MOST_COMMITS)];
const WITH_PATCH = ["-p", "-U1", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/"];

const trimmed =
  (git: Git): Git =>
  async (args) => {
    const output = await git(args);
    return output.trim();
  };

const orNothing =
  (read: Git): Git =>
  async (args) => {
    try {
      return await read(args);
    } catch {
      return "";
    }
  };

async function movesIn(read: Git): Promise<RefMove[]> {
  return parseReflog(await read(REFLOG));
}

export async function readChanges(git: Git, limit: number): Promise<ChangeSummary[]> {
  const moves = await movesIn(trimmed(git));
  return changesIn(moves).slice(0, limit);
}

function largeFiles(numstat: string): string[] {
  return numstat.split("\n").flatMap((line) => {
    const [added = "", removed = "", path = ""] = line.split("\t", 3);
    const isLarge = path !== "" && (added === "-" || Number(added) + Number(removed) > MOST_CHANGED_LINES);
    return isLarge && !path.includes(" => ") ? `:(exclude,top,literal)${path}` : [];
  });
}

async function listCommits(read: Git, range: string, limit = MOST_COMMITS): Promise<CommitFacts[]> {
  return parseCommits(await read([...COMMITS, String(limit), ...OWN_LINE, range]));
}

async function commitsWithFiles(read: Git, range: string, merges: "--no-merges" | "-m" = "--no-merges"): Promise<CommitFacts[]> {
  const listed = await listCommits(read, range);
  if (listed.length === 0 || listed.length >= MOST_COMMITS) return listed;
  const large = new Set(largeFiles(await read([...COUNTED, merges, range])));
  const paths = large.size > 0 ? ["--", ":/", ...large] : [];
  const patched = parseCommits(await read([...COMMITS, String(MOST_COMMITS), ...OWN_LINE, ...WITH_PATCH, merges, range, ...paths]));
  const files = new Map(patched.map((commit) => [commit.sha, commit.files]));
  return listed.map((commit) => ({ ...commit, files: files.get(commit.sha) ?? [] }));
}

async function trunksAt(attempt: Git, { branch, at, after }: ChangeSummary, moves: RefMove[]): Promise<Trunk[]> {
  const refs = TRUNKS.flatMap((name) => [`refs/heads/${name}`, `refs/remotes/origin/${name}`]).filter((ref) => ref !== `refs/heads/${branch}`);
  const known = refs.map((ref) => ({ name: ref.replace(/^refs\/(heads|remotes)\//, ""), sha: tipBefore(moves, ref, at) })).filter(({ sha }) => sha !== "");
  return Promise.all(known.map(async (trunk) => ({ ...trunk, fork: await attempt(["merge-base", trunk.sha, after]) })));
}

function closestTrunk(trunks: Trunk[], context: CommitFacts[]): Trunk {
  const depth = ({ fork }: Trunk): number => context.findIndex(({ sha }) => sha === fork);
  const [closest = NO_TRUNK] = trunks.filter((trunk) => depth(trunk) !== -1).toSorted((a, b) => depth(a) - depth(b));
  return closest;
}

async function nameAt(read: Git, { sha, name }: { sha: string; name: string }, trunks: Trunk[]): Promise<string> {
  const known = name === "" ? trunks.find((trunk) => trunk.sha === sha)?.name : name;
  return known ?? read(["for-each-ref", `--points-at=${sha}`, "--count=1", SHORT_NAME, ...ANY_BRANCH]);
}

async function mergedCommits(read: Git, { action }: ChangeSummary, { parents, subject }: CommitFacts): Promise<NamedCommits> {
  const [into, from] = parents;
  if (into === undefined || from === undefined) return NOBODY;
  return { name: mergedName(action, subject), commits: await listCommits(read, `${into}..${from}`) };
}

async function pickedCommit(read: Git, copy: CommitFacts): Promise<NamedCommits> {
  const candidates = parseCommits(await read([...COMMITS, String(SOURCES), "--all"]));
  const source = candidates.find(
    ({ sha, author, authoredAt, subject }) => sha !== copy.sha && author === copy.author && authoredAt === copy.authoredAt && subject === copy.subject,
  );
  if (!source) return NOBODY;
  const name = await read(["for-each-ref", `--contains=${source.sha}`, "--count=1", SHORT_NAME, ...ANY_BRANCH]);
  return { name: name === "" ? "another branch" : name, commits: [source] };
}

async function otherCommits(read: Git, summary: ChangeSummary, tip: CommitFacts | undefined): Promise<NamedCommits> {
  if (tip && summary.kind === "merge") return mergedCommits(read, summary, tip);
  return tip && summary.kind === "pick" ? pickedCommit(read, tip) : NOBODY;
}

const rangeOf = (from: string, to: string): string => (from === "" ? to : `${from}..${to}`);

const ontoOf = ({ action }: ChangeSummary, base: string): string => {
  const onto = / onto (?<sha>[0-9a-f]{7,64})$/.exec(action)?.groups?.["sha"] ?? "";
  return onto === base ? "" : onto;
};

async function baseOf(read: Git, { kind, before, after }: ChangeSummary): Promise<string> {
  if (before !== null) return read(["merge-base", before, after]);
  return kind === "start" ? after : "";
}

export async function readChangeFacts(git: Git, id: string): Promise<ChangeFacts | null> {
  const read = trimmed(git);
  const attempt = orNothing(read);
  const moves = await movesIn(read);
  const summary = changesIn(moves).find((change) => change.id === id);
  if (!summary) return null;
  const base = await baseOf(attempt, summary);
  const onto = ontoOf(summary, base);
  const upstream = onto === "" ? [] : await commitsWithFiles(read, rangeOf(base, onto));
  const [before, after, trunks] = await Promise.all([
    summary.before === null ? [] : commitsWithFiles(read, rangeOf(base, summary.before)),
    commitsWithFiles(read, rangeOf(upstream.length > 0 ? onto : base, summary.after), summary.kind === "merge" ? "-m" : "--no-merges"),
    trunksAt(attempt, summary, moves),
  ]);
  const [context, name, other] = await Promise.all([
    base === "" ? [] : listCommits(read, base, CONTEXT),
    upstream.length > 0 ? nameAt(read, { sha: onto, name: summary.onto }, trunks) : "",
    otherCommits(read, summary, after[0]),
  ]);
  const isCut = Math.max(before.length, after.length) >= MOST_COMMITS;
  return { summary, before, after, context, upstream: { name, commits: upstream }, other, trunk: closestTrunk(trunks, context), isCut };
}
