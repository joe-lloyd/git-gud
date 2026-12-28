import type { ChangeKind, ChangeSummary } from "./types";

const FIELD = "\u{1F}";
const RECORD = "\u{1E}";
const SAME_MOMENT = 2;

export const REFLOG_FORMAT = `${["%H", "%gD", "%gs", "%s", "%an", "%(trailers:key=Co-authored-by,valueonly,separator=%x2C)"].join("%x1f")}%x1e`;

const AGENTS = ["Claude", "Codex", "Copilot", "Cursor", "Gemini", "Aider", "Devin", "Jules"];

const KINDS: readonly (readonly [RegExp, ChangeKind])[] = [
  [/^commit \(amend\)/, "amend"],
  [/^commit \(merge\)/, "merge"],
  [/^commit/, "commit"],
  [/^cherry-pick/, "pick"],
  [/^revert/, "revert"],
  [/fast-forward$/i, "update"],
  [/^(rebase|pull\b.*\(finish\))/, "rebase"],
  [/^(merge|pull)\b/, "merge"],
  [/^(reset|branch: Reset)/, "reset"],
  [/^branch: Created/, "start"],
];

export interface RefMove {
  ref: string;
  sha: string;
  at: number;
  action: string;
  subject: string;
  people: string;
}

interface Change extends RefMove {
  branch: string;
  before: string | null;
  onto: string;
}

function parseMove(record: string): RefMove[] {
  const [sha = "", selector = "", action = "", subject = "", ...people] = record.trim().split(FIELD);
  const place = /^(?<ref>.+)@\{(?<at>\d+)/.exec(selector)?.groups;
  return place?.["ref"] === undefined ? [] : [{ ref: place["ref"], sha, at: Number(place["at"]), action, subject, people: people.join(" ") }];
}

export const parseReflog = (raw: string): RefMove[] => raw.split(RECORD).flatMap((record) => parseMove(record));

const kindOf = (action: string): ChangeKind => KINDS.find(([pattern]) => pattern.test(action))?.[1] ?? "update";

export const mergedName = (action: string): string => /^(?:merge|pull) (?<name>[^:]+):/.exec(action)?.groups?.["name"] ?? "another branch";

const isFirst = (action: string): boolean => /^(branch: Created|commit \(initial\))/.test(action);

function branchChanges(moves: RefMove[]): Change[] {
  return moves.flatMap((move, index) => {
    const before = moves[index + 1]?.sha ?? null;
    const branch = move.ref.replace("refs/heads/", "");
    return before === null && !isFirst(move.action) ? [] : { ...move, branch, before, onto: "" };
  });
}

const NO_BRANCH = /^([0-9a-f]{7,64}|HEAD|origin\/.*|.*[~^@].*)$/;
const KEEP_REMOTES = /^([0-9a-f]{7,64}|HEAD|.*[~^@].*)$/;

const branchNamed = (name = "", unnamed = NO_BRANCH): string => (unnamed.test(name) ? "" : name);

interface Walk {
  branch: string;
  sha: string;
  base: string;
  baseName: string;
  tips: Map<string, string>;
}

function finishedRebase(move: RefMove, walk: Walk): Change[] {
  const branch = /refs\/heads\/(?<name>.+)$/.exec(move.action)?.groups?.["name"] ?? walk.branch;
  const before = walk.tips.get(branch);
  const action = `rebase (finish): refs/heads/${branch} onto ${walk.base}`;
  walk.base = "";
  walk.branch = branch;
  return before === undefined ? [] : [{ ...move, action, branch, before, onto: walk.baseName }];
}

function stepOf(move: RefMove, walk: Walk): Change[] {
  if (move.action.includes("(start)")) {
    walk.base = move.sha;
    walk.baseName = branchNamed(/checkout (?<name>\S+)$/.exec(move.action)?.groups?.["name"], KEEP_REMOTES);
    return [];
  }
  if (move.action.includes("(finish)")) return finishedRebase(move, walk);
  if (move.action.includes("(abort)")) walk.base = "";
  if (walk.base !== "" || walk.branch === "" || walk.sha === "" || move.action.includes("(abort)")) return [];
  return [{ ...move, branch: walk.branch, before: walk.sha, onto: "" }];
}

function headChanges(moves: RefMove[]): Change[] {
  const oldestFirst = moves.toReversed();
  const switches = /^checkout: moving from (?<from>\S+) to (?<to>\S+)$/;
  const first = oldestFirst.map(({ action }) => switches.exec(action)?.groups?.["from"]).find((name) => name !== undefined);
  const walk: Walk = { branch: branchNamed(first), sha: "", base: "", baseName: "", tips: new Map() };
  return oldestFirst
    .flatMap((move) => {
      const to = switches.exec(move.action)?.groups?.["to"];
      if (to !== undefined) walk.branch = branchNamed(to);
      const changes = to === undefined ? stepOf(move, walk) : [];
      walk.sha = move.sha;
      if (walk.base === "") walk.tips.set(walk.branch, move.sha);
      return changes;
    })
    .toReversed();
}

function titleOf(kind: ChangeKind, { branch, subject, action }: Change): string {
  const titles: Record<ChangeKind, string> = {
    commit: `Committed “${subject}”`,
    amend: `Amended “${subject}”`,
    pick: `Picked “${subject}”`,
    revert: `Committed “${subject}”`,
    merge: `Merged ${mergedName(action)} into ${branch}`,
    update: `Updated ${branch}`,
    rebase: `Rebased ${branch}`,
    reset: `Reset ${branch}`,
    start: `Started ${branch}`,
  };
  return titles[kind];
}

const WRITES_A_COMMIT = new Set<ChangeKind>(["commit", "amend", "pick", "revert", "merge"]);

function actorOf(kind: ChangeKind, people: string): string | null {
  if (!WRITES_A_COMMIT.has(kind)) return null;
  const known = people.toLowerCase();
  return AGENTS.find((name) => known.includes(name.toLowerCase())) ?? null;
}

function summaryOf(change: Change): ChangeSummary {
  const { branch, before, sha, at, action, people, onto } = change;
  const kind = kindOf(action);
  return { id: `${branch}@${String(at)}:${before ?? ""}..${sha}`, kind, branch, title: titleOf(kind, change), actor: actorOf(kind, people), at, before, after: sha, action, onto };
}

function newestFirst(moves: RefMove[]): (a: Change, b: Change) => number {
  const heads = moves.filter(({ ref }) => !ref.startsWith("refs/"));
  const rank = ({ sha, at, before }: Change): number => heads.findLastIndex((move) => move.sha === sha && move.at === at) * 2 + (before === null ? 0 : 1);
  return (a, b) => b.at - a.at || rank(a) - rank(b);
}

export function changesIn(moves: RefMove[]): ChangeSummary[] {
  const refs = [...new Set(moves.map(({ ref }) => ref))];
  const logOf = (ref: string): RefMove[] => moves.filter((move) => move.ref === ref);
  const fromBranches = refs.filter((ref) => ref.startsWith("refs/heads/")).flatMap((ref) => branchChanges(logOf(ref)));
  const fromHeads = refs.filter((ref) => ref === "HEAD" || ref.endsWith("/HEAD")).flatMap((ref) => headChanges(logOf(ref)));
  const kept: Change[] = [];
  for (const change of [...fromBranches, ...fromHeads]) {
    const known = kept.find(({ before, sha, at }) => before === change.before && sha === change.sha && Math.abs(at - change.at) <= SAME_MOMENT);
    if (known) known.onto ||= change.onto;
    else if (change.before !== change.sha) kept.push(change);
  }
  return kept.toSorted(newestFirst(moves)).map((change) => summaryOf(change));
}

export const tipBefore = (moves: RefMove[], ref: string, at: number): string => moves.find((move) => move.ref === ref && move.at <= at)?.sha ?? "";
