import { type Fold, type Pair, type Rewrite, editsBetween, matchRewrite, movedIds } from "./match";
import { type Beat, type Teller, count, detailOf, firstStage, messageFile, placeOf, quote, removed, settled, tellerOf } from "./teller";
import type { Card, ChangeFacts, CommitFacts, Replay } from "./types";
import { cardOf, castOf, sceneryOf } from "./view";
import { diffLines, diffWords } from "./words";

const ONE_BY_ONE = 4;

const isReworded = ({ old, now }: Pair): boolean => old.subject !== now.subject || old.body !== now.body;

interface Plan extends Rewrite {
  order: string[];
  moved: string[];
  beside: string[];
  edited: Pair[];
}

function planOf(facts: ChangeFacts): Plan {
  const rewrite = matchRewrite(facts);
  const idOf = (sha: string): string => rewrite.pairs.find(({ now }) => now.sha === sha)?.old.sha ?? sha;
  const order = facts.after.map(({ sha }) => idOf(sha));
  const kept = new Set(rewrite.pairs.map(({ old }) => old.sha));
  const before = facts.before.map(({ sha }) => sha).filter((sha) => kept.has(sha));
  const moved = movedIds(before, order.filter((id) => kept.has(id)));
  return {
    ...rewrite,
    order,
    moved,
    beside: [...moved, ...rewrite.added.map(({ sha }) => sha)].flatMap((id) => order[order.indexOf(id) + 1] ?? []),
    edited: rewrite.pairs.filter((pair) => rewrite.folds.every(({ into }) => into !== pair) && editsBetween(pair).length > 0),
  };
}

function busyIds({ pairs, folds, dropped, moved, beside, edited }: Plan): Set<string> {
  return new Set([
    ...moved,
    ...beside,
    ...dropped.map(({ sha }) => sha),
    ...folds.flatMap(({ commit, into }) => [commit.sha, into.old.sha]),
    ...[...pairs.filter((pair) => isReworded(pair)), ...edited].map(({ old }) => old.sha),
  ]);
}

function groups<T>(items: T[]): T[][] {
  if (items.length === 0) return [];
  return items.length <= ONE_BY_ONE ? items.map((item) => [item]) : [items];
}

function tellMove({ play, stage }: Teller, facts: ChangeFacts): void {
  const { summary, upstream } = facts;
  if (upstream.commits.length === 0) return;
  const { branch } = stage();
  const place = placeOf(facts);
  play({
    motion: "move",
    caption: `Cuts ${summary.branch} off its old place and sticks it on top of ${place}`,
    hot: branch,
    detail: { title: `${summary.branch} onto ${place}`, card: "", files: [] },
    change: { isMoved: true },
  });
}

const nameOf = ([first, ...rest]: CommitFacts[]): string => (first && rest.length === 0 ? quote(first.subject) : count(rest.length + 1, "commit"));

function without(group: CommitFacts[], { stage, ground }: Teller): Pick<Beat, "change" | "hot"> {
  const hot = group.map(({ sha }) => sha);
  const left = stage().branch.filter((id) => !hot.includes(id));
  return { hot, change: { branch: left, tip: left[0] ?? ground } };
}

function tellDrops(teller: Teller, dropped: CommitFacts[]): void {
  for (const group of groups(dropped)) {
    const [first] = group;
    if (first) teller.play({ motion: "drop", caption: `Cuts out ${nameOf(group)}`, detail: detailOf(first, removed(first.files)), ...without(group, teller) });
  }
}

function placed(branch: string[], ids: string[], order: string[]): string[] {
  let list = branch;
  for (const id of ids) {
    const rest = list.filter((other) => other !== id);
    const below = order.slice(order.indexOf(id) + 1).find((other) => rest.includes(other));
    list = rest.toSpliced(below === undefined ? rest.length : rest.indexOf(below), 0, id);
  }
  return list;
}

function tellReorder({ play, stage }: Teller, { moved, order, pairs }: Plan): void {
  for (const group of groups(moved.toReversed())) {
    const branch = placed(stage().branch, group, order);
    const [id = ""] = group;
    const below = stage().cards[branch[branch.indexOf(id) + 1] ?? ""]?.subject;
    const commit = pairs.find(({ old }) => old.sha === id)?.old;
    if (!commit) continue;
    const place = below === undefined ? "at the start of the branch" : `on top of ${quote(below)}`;
    const caption = group.length === 1 ? `Cuts out ${quote(commit.subject)} and sticks it ${place}` : `Puts ${count(group.length, "commit")} in a new order`;
    play({ motion: "move", caption, hot: group.toReversed(), detail: detailOf(commit, settled(commit.files)), change: { branch, tip: branch[0] ?? "" } });
  }
}

function tellFolds(teller: Teller, { folds, pairs }: Plan): void {
  for (const pair of pairs) {
    const group = folds.filter(({ into }) => into === pair).map(({ commit }: Fold) => commit);
    if (group.length === 0) continue;
    teller.play({
      motion: "fold",
      caption: `Folds ${nameOf(group)} into ${quote(pair.old.subject)}`,
      target: pair.old.sha,
      detail: detailOf(pair.old, [...settled(pair.old.files), ...group.flatMap(({ files }) => files)]),
      ...without(group, teller),
    });
  }
}

function tellAuthors({ play, stage }: Teller, pairs: Pair[]): void {
  for (const { old, now } of pairs) {
    const card = stage().cards[old.sha];
    if (!card || old.author === now.author) continue;
    const caption = `Changes the author of ${quote(old.subject)} to ${now.author}`;
    play({ motion: "mark", caption, hot: [old.sha], detail: detailOf(old, settled(now.files)), change: { cards: { [old.sha]: { ...card, author: now.author } } } });
  }
}

function tellWords({ play }: Teller, pairs: Pair[]): void {
  for (const pair of pairs) {
    if (!isReworded(pair)) continue;
    const { old, now } = pair;
    const files = old.body === now.body ? settled(now.files) : messageFile(diffLines(old.body, now.body));
    const words = old.subject === now.subject ? {} : { [old.sha]: diffWords(old.subject, now.subject) };
    play({
      motion: "word",
      caption: `Rewrites the message of ${quote(old.subject)}`,
      hot: [old.sha],
      words,
      detail: detailOf(old, files),
      change: { cards: { [old.sha]: cardOf(now) } },
    });
  }
}

function tellEdits({ play }: Teller, edited: Pair[]): void {
  for (const pair of edited) {
    const caption = `Changes what is in ${quote(pair.now.subject)}`;
    play({ motion: "mark", caption, hot: [pair.old.sha], detail: { ...detailOf(pair.now, editsBetween(pair)), card: pair.old.sha } });
  }
}

function tellAdded({ play, stage }: Teller, { added, order }: Plan): void {
  for (const group of groups(added.toReversed())) {
    const [first] = group;
    if (!first) continue;
    const branch = placed(stage().branch, group.map(({ sha }) => sha), order);
    const caption = group.length === 1 ? `Adds ${quote(first.subject)}` : `Adds ${count(group.length, "commit")}`;
    const cards = Object.fromEntries(group.map((commit) => [commit.sha, cardOf(commit)]));
    play({ motion: "add", caption, hot: group.map(({ sha }) => sha), detail: detailOf(first, first.files), change: { branch, tip: branch[0] ?? "", cards } });
  }
}

function withNewIds({ start, steps }: Replay, pairs: Pair[]): Replay {
  const newIds = new Map(pairs.map(({ old, now }) => [old.sha, cardOf(now).sha]));
  const renumber = (cards: Record<string, Card>): Record<string, Card> =>
    Object.fromEntries(Object.entries(cards).map(([id, card]) => [id, { ...card, sha: newIds.get(id) ?? card.sha }]));
  return { start, steps: steps.map((step) => ({ ...step, view: { ...step.view, cards: renumber(step.view.cards) } })) };
}

export function rewriteReplay(facts: ChangeFacts): Replay {
  const plan = planOf(facts);
  const busy = busyIds(plan);
  const teller = tellerOf(sceneryOf(facts), firstStage(facts, castOf(facts.before, (sha) => busy.has(sha))));
  tellMove(teller, facts);
  tellDrops(teller, plan.dropped);
  tellReorder(teller, plan);
  tellFolds(teller, plan);
  tellAuthors(teller, plan.pairs);
  tellWords(teller, plan.pairs);
  tellEdits(teller, plan.edited);
  tellAdded(teller, plan);
  const { branch } = teller.stage();
  if (teller.replay().steps.length === 0) {
    const caption = `Writes ${count(facts.after.length, "commit")} again`;
    teller.play({ motion: "mark", caption, hot: branch, detail: { title: facts.summary.branch, card: "", files: [] } });
  }
  return withNewIds(teller.replay(), plan.pairs);
}
