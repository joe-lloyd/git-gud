import { formatOf, recordsOf } from "./records";
import type { ChangeKind, ChangeSummary } from "./types";

const SAME_MOMENT = 2;
const FIELDS = ["%H", "%gD", "%gs", "%s", "%an", "%(trailers:key=Co-authored-by,valueonly,separator=%x2C)"];

export const REFLOG_FORMAT = formatOf(FIELDS);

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
  rank: number;
}

function parseMove([sha = "", selector = "", action = "", subject = "", ...people]: string[]): RefMove[] {
  const place = /^(?<ref>.+)@\{(?<at>\d+)/.exec(selector)?.groups;
  return place?.["ref"] === undefined ? [] : [{ ref: place["ref"], sha, at: Number(place["at"]), action, subject, people: people.join(" ") }];
}

export const parseReflog = (raw: string): RefMove[] => recordsOf(raw, FIELDS.length).flatMap((record) => parseMove(record));

const kindOf = (action: string): ChangeKind => KINDS.find(([pattern]) => pattern.test(action))?.[1] ?? "update";

export function mergedName(action: string, subject: string): string {
  const named = /^(?:merge|pull) (?<name>[^:]+):/.exec(action) ?? /^Merge (?:remote-tracking )?branch '(?<name>[^']+)'/.exec(subject);
  return named?.groups?.["name"] ?? "another branch";
}

const isFirst = (action: string): boolean => /^(branch: Created|commit \(initial\))/.test(action);

function branchChanges(moves: RefMove[], heads: RefMove[][]): Change[] {
  const rankOf = (branch: string, at: number): number =>
    Math.max(...heads.map((log) => log.findIndex((move) => move.at === at && SWITCH.exec(move.action)?.groups?.["to"] === branch)));
  return moves.flatMap((move, index) => {
    const before = moves[index + 1]?.sha ?? null;
    const branch = move.ref.replace("refs/heads/", "");
    return before === null && !isFirst(move.action) ? [] : { ...move, branch, before, onto: "", rank: rankOf(branch, move.at) };
  });
}

const NO_BRANCH = /^([0-9a-f]{7,64}|HEAD|origin\/.*|.*[~^@].*)$/;
const SWITCH = /^checkout: moving from (?<from>\S+) to (?<to>\S+)$/;
const RENAME = /^Branch: renamed refs\/heads\/(?<from>\S+) to refs\/heads\/(?<to>\S+)$/;
const KEEP_REMOTES = /^([0-9a-f]{7,64}|HEAD|.*[~^@].*)$/;

const branchNamed = (name = "", unnamed = NO_BRANCH): string => (unnamed.test(name) ? "" : name);

interface Walk {
  branch: string;
  sha: string;
  base: string;
  baseName: string;
  tips: Map<string, string>;
}

type Step = Omit<Change, "rank">;

function finishedRebase(move: RefMove, walk: Walk): Step[] {
  const branch = /refs\/heads\/(?<name>.+)$/.exec(move.action)?.groups?.["name"] ?? walk.branch;
  const before = walk.tips.get(branch);
  const action = `rebase (finish): refs/heads/${branch} onto ${walk.base}`;
  walk.base = "";
  walk.branch = branch;
  return before === undefined ? [] : [{ ...move, action, branch, before, onto: walk.baseName }];
}

function stepOf(move: RefMove, walk: Walk): Step[] {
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

interface Turn {
  from: string;
  to: string;
  isRename: boolean;
}

function turnOf({ action }: RefMove): Turn | null {
  const renamed = RENAME.exec(action);
  const { from, to } = (renamed ?? SWITCH.exec(action))?.groups ?? {};
  return from === undefined || to === undefined ? null : { from, to, isRename: renamed !== null };
}

function headChanges(moves: RefMove[]): Change[] {
  const turns = moves.map((move) => turnOf(move));
  const walk: Walk = { branch: branchNamed(turns.findLast((turn) => turn !== null)?.from), sha: "", base: "", baseName: "", tips: new Map() };
  let changes: Change[] = [];
  for (const [age, move] of moves.toReversed().entries()) {
    const rank = moves.length - 1 - age;
    const turn = turns[rank];
    if (turn) {
      if (turn.isRename) changes = changes.map((change) => (change.branch === turn.from ? { ...change, branch: turn.to } : change));
      walk.branch = branchNamed(turn.to);
    } else changes.push(...stepOf(move, walk).map((step) => ({ ...step, rank })));
    walk.sha = move.sha;
    if (walk.base === "") walk.tips.set(walk.branch, move.sha);
  }
  return changes.toReversed();
}

function titleOf(kind: ChangeKind, { branch, subject, action }: Change): string {
  const titles: Record<ChangeKind, string> = {
    commit: `Committed “${subject}”`,
    amend: `Amended “${subject}”`,
    pick: `Picked “${subject}”`,
    revert: `Committed “${subject}”`,
    merge: `Merged ${mergedName(action, subject)} into ${branch}`,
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

export function changesIn(moves: RefMove[]): ChangeSummary[] {
  const refs = [...new Set(moves.map(({ ref }) => ref))];
  const logOf = (ref: string): RefMove[] => moves.filter((move) => move.ref === ref);
  const heads = refs.filter((ref) => ref === "HEAD" || ref.endsWith("/HEAD")).map((ref) => logOf(ref));
  const kept = refs.filter((ref) => ref.startsWith("refs/heads/")).flatMap((ref) => branchChanges(logOf(ref), heads));
  const walked = heads.flatMap((log) => headChanges(log));
  for (const change of walked) {
    const known = kept.find(({ branch, before, sha, at }) => branch === change.branch && before === change.before && sha === change.sha && Math.abs(at - change.at) <= SAME_MOMENT);
    if (known) Object.assign(known, { onto: known.onto === "" ? change.onto : known.onto, rank: change.rank });
    else kept.push(change);
  }
  const summaries = kept.filter(({ before, sha }) => before !== sha).toSorted((a, b) => b.at - a.at || a.rank - b.rank).map((change) => summaryOf(change));
  return [...new Map(summaries.map((summary) => [summary.id, summary])).values()];
}

export const tipBefore = (moves: RefMove[], ref: string, at: number): string => moves.find((move) => move.ref === ref && move.at <= at)?.sha ?? "";
