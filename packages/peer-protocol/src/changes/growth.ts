import { count, detailOf, firstStage, messageFile, placeOf, quote, removed, settled, tellerOf } from "./teller";
import type { ChangeFacts, CommitFacts, DiffLine, FileChange, Replay } from "./types";
import { type Scenery, cardOf, castOf, sceneryOf } from "./view";

const DRAFT = "Uncommitted changes";
const FILES_ONE_BY_ONE = 3;
const VERB: Record<FileChange["status"], string> = { added: "Adds", changed: "Changes", removed: "Removes", renamed: "Renames" };

const nothing = { ids: [], cards: {} };

const fileName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

const added = (text: string): DiffLine[] => (text === "" ? [] : text.split("\n").map((line) => ({ mark: "+", text: line })));

const TESTS = /(^|\/)(tests?|spec|__tests__|e2e)\/|\.(test|spec)\./;
const RECORDS = /\.(json|lock|md|snap|svg|ya?ml|gen|txt)$|(^|\/)\.[^/]+$/;

function rankOf({ path }: FileChange): number {
  if (RECORDS.test(path)) return 2;
  return TESTS.test(path) ? 1 : 0;
}

function fileGroups(files: FileChange[]): FileChange[][] {
  const ranked = files.toSorted((a, b) => rankOf(a) - rankOf(b));
  const first = ranked.slice(0, FILES_ONE_BY_ONE).map((file) => [file]);
  const rest = ranked.slice(FILES_ONE_BY_ONE);
  return rest.length > 0 ? [...first, rest] : first;
}

function commitReplay(facts: ChangeFacts, commit: CommitFacts): Replay {
  const teller = tellerOf(sceneryOf(facts), firstStage(facts, nothing));
  const { sha, subject, files, body } = commit;
  for (const [index, group] of fileGroups(files).entries()) {
    const [file] = group;
    if (!file) continue;
    const caption = group.length === 1 ? `${VERB[file.status]} ${fileName(file.path)}` : `Changes ${count(group.length, "more file")}`;
    const change = { branch: [sha], draft: sha, cards: { [sha]: { subject: DRAFT, author: commit.author, sha: "" } } };
    teller.play({ motion: index === 0 ? "add" : "mark", caption, hot: [sha], detail: { title: DRAFT, card: "", files: group }, change });
  }
  const done = { branch: [sha], tip: sha, draft: "", cards: { [sha]: cardOf(commit) } };
  const detail = detailOf(commit, [...messageFile(added(body)), ...settled(files)]);
  if (files.length === 0) teller.play({ motion: "add", caption: `Commits ${quote(subject)}`, hot: [sha], detail, change: done });
  else teller.play({ motion: "word", caption: "Commits it with a message", hot: [sha], words: { [sha]: [{ mark: "-", text: DRAFT }, { mark: "+", text: subject }] }, detail, change: done });
  return teller.replay();
}

function pickReplay(facts: ChangeFacts, commit: CommitFacts): Replay {
  const teller = tellerOf(sceneryOf(facts), firstStage(facts, nothing));
  const [source] = facts.other.commits;
  teller.play({
    motion: "copy",
    caption: `Copies ${quote(commit.subject)} from ${facts.other.name} and sticks the copy on ${facts.summary.branch}`,
    hot: [commit.sha],
    target: source?.sha ?? "",
    detail: detailOf(commit, commit.files),
    change: { branch: [commit.sha], tip: commit.sha, cards: { [commit.sha]: cardOf(commit) } },
  });
  return teller.replay();
}

function mergeReplay(facts: ChangeFacts, commit: CommitFacts): Replay {
  const teller = tellerOf(sceneryOf(facts), firstStage(facts, nothing));
  const files = facts.other.commits.flatMap((merged) => merged.files);
  teller.play({
    motion: "add",
    caption: `Merges ${facts.other.name} into ${facts.summary.branch}`,
    hot: [commit.sha],
    detail: detailOf(commit, files),
    change: { branch: [commit.sha], tip: commit.sha, isJoined: true, cards: { [commit.sha]: cardOf(commit) } },
  });
  return teller.replay();
}

function manyReplay(facts: ChangeFacts, scenery: Scenery): Replay {
  const { after, summary } = facts;
  const teller = tellerOf(scenery, firstStage(facts, nothing));
  const cast = castOf(after, () => false);
  const [first] = after;
  if (!first) {
    const [at] = facts.context;
    const caption = `Starts ${summary.branch}${at ? ` at ${quote(at.subject)}` : ""}`;
    teller.play({ motion: "mark", caption, hot: at ? [at.sha] : [], detail: { title: summary.branch, card: "", files: [] }, change: { tip: at?.sha ?? "" } });
    return teller.replay();
  }
  const caption = `Brings in ${count(after.length, "commit")}`;
  teller.play({ motion: "add", caption, hot: cast.ids, detail: detailOf(first, first.files), change: { branch: cast.ids, tip: cast.ids[0] ?? "", cards: cast.cards } });
  return teller.replay();
}

export function catchUpReplay(facts: ChangeFacts): Replay {
  const teller = tellerOf(sceneryOf(facts), firstStage(facts, nothing));
  const { branch } = facts.summary;
  const detail = { title: branch, card: "", files: [] };
  teller.play({ motion: "mark", caption: `Moves ${branch} up to ${placeOf(facts)}`, hot: [teller.ground], detail, change: { tip: teller.ground } });
  return teller.replay();
}

export function growthReplay(facts: ChangeFacts): Replay {
  const { after, other, summary } = facts;
  const [commit] = after;
  if (!commit || after.length > 1 || summary.kind === "update") return manyReplay(facts, sceneryOf(facts));
  if (other.commits.length === 0) return commitReplay(facts, commit);
  return summary.kind === "merge" ? mergeReplay(facts, commit) : pickReplay(facts, commit);
}

export function shrinkReplay(facts: ChangeFacts): Replay {
  const { before, context, summary } = facts;
  const cast = castOf(before, () => false);
  const teller = tellerOf(sceneryOf(facts), firstStage(facts, cast));
  const [first] = before;
  const what = first && before.length === 1 ? quote(first.subject) : count(before.length, "commit");
  const files = first ? removed(first.files) : [];
  const detail = { title: first?.subject ?? summary.branch, card: "", files };
  teller.play({ motion: "drop", caption: `Takes ${what} off ${summary.branch}`, hot: cast.ids, detail, change: { branch: [], tip: context[0]?.sha ?? "" } });
  return teller.replay();
}
