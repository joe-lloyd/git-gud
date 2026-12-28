import type { Card, ChangeFacts, CommitFacts, Lane, Link, Row, Tip, View } from "./types";

export interface Cast {
  ids: string[];
  cards: Record<string, Card>;
}

export interface Scenery {
  branch: string;
  upstream: Cast & { name: string };
  other: Cast & { name: string; isMerged: boolean };
  context: Row[];
  trunk: { name: string; sha: string };
}

export interface Stage {
  branch: string[];
  tip: string;
  draft: string;
  isMoved: boolean;
  isJoined: boolean;
  cards: Record<string, Card>;
}

const LONGEST_RUN = 5;

export const cardOf = ({ subject, author, sha }: CommitFacts): Card => ({ subject, author, sha: sha.slice(0, 7) });

function shorten(run: CommitFacts[]): Cast {
  const [first, ...rest] = run;
  const last = rest.at(-1);
  if (!first || !last || run.length <= LONGEST_RUN) {
    return { ids: run.map(({ sha }) => sha), cards: Object.fromEntries(run.map((commit) => [commit.sha, cardOf(commit)])) };
  }
  const more = `more:${first.sha}`;
  const cards = { [first.sha]: cardOf(first), [more]: { subject: `${String(run.length - 2)} more commits`, author: "", sha: "" }, [last.sha]: cardOf(last) };
  return { ids: [first.sha, more, last.sha], cards };
}

export const joinCasts = (casts: Cast[]): Cast => ({
  ids: casts.flatMap(({ ids }) => ids),
  cards: Object.fromEntries(casts.flatMap(({ cards }) => Object.entries(cards))),
});

export function briefOf(commits: CommitFacts[]): Cast {
  const [first] = commits;
  if (!first || commits.length <= LONGEST_RUN) return castOf(commits, () => false);
  const more = `more:${first.sha}`;
  return { ids: [first.sha, more], cards: { [first.sha]: cardOf(first), [more]: { subject: "many more commits", author: "", sha: "" } } };
}

export function castOf(commits: CommitFacts[], isBusy: (sha: string) => boolean): Cast {
  const runs: CommitFacts[][] = [];
  for (const commit of commits) {
    const run = runs.at(-1);
    if (run?.[0] && !isBusy(run[0].sha) && !isBusy(commit.sha)) run.push(commit);
    else runs.push([commit]);
  }
  return joinCasts(runs.map((run) => shorten(run)));
}

export function sceneryOf({ summary, upstream, other, context, trunk }: ChangeFacts): Scenery {
  const fork = context.findIndex(({ sha }) => sha === trunk.fork);
  const firstShared = upstream.commits.length > 0 ? 0 : fork;
  const laneAt = (index: number): Lane => (firstShared === -1 || index < firstShared ? 0 : 1);
  return {
    branch: summary.branch,
    upstream: { ...castOf(upstream.commits, () => false), name: upstream.name },
    other: { ...castOf(other.commits, () => false), name: other.name, isMerged: summary.kind === "merge" },
    context: context.map(({ sha }, index) => ({ id: sha, lane: laneAt(index) })),
    trunk,
  };
}

function rowsOf({ upstream, other, context }: Scenery, { branch, isMoved, isJoined }: Stage): Row[] {
  const shared = upstream.ids.map((id): Row => ({ id, lane: 1 }));
  const beside = other.ids.map((id): Row => ({ id, lane: 2 }));
  const own = branch.map((id): Row => ({ id, lane: 0 }));
  const joint = isJoined ? own.slice(0, 1) : [];
  return [
    ...(isMoved ? [] : shared),
    ...joint,
    ...(other.isMerged ? beside : []),
    ...own.slice(joint.length),
    ...(isMoved ? shared : []),
    ...context,
    ...(other.isMerged ? [] : beside),
  ];
}

function linksOf(rows: Row[], { isJoined }: Stage): Link[] {
  const lanes = ([0, 1, 2] as const).map((lane) => rows.filter((row) => row.lane === lane));
  const chains = lanes.flatMap((lane) => lane.slice(1).map((row, index): Link => ({ child: lane[index]?.id ?? "", parent: row.id, shape: "chain" })));
  const root = lanes[0]?.at(-1);
  const ground = root ? rows.slice(rows.indexOf(root)).find(({ lane }) => lane === 1) : undefined;
  const forks: Link[] = root && ground ? [{ child: root.id, parent: ground.id, shape: "fork" }] : [];
  const [joint, beside] = [lanes[0]?.[0], lanes[2]?.[0]];
  const joins: Link[] = isJoined && joint && beside ? [{ child: joint.id, parent: beside.id, shape: "merge" }] : [];
  return [...chains, ...forks, ...joins];
}

function tipsOf({ branch, upstream, other, trunk }: Scenery, rows: Row[], tip: string): Tip[] {
  const [shared = trunk.sha] = upstream.ids;
  const named = [
    { name: branch, on: tip },
    { name: upstream.ids.length > 0 ? upstream.name : trunk.name, on: shared },
    { name: other.name, on: other.ids[0] ?? "" },
  ];
  const seen = new Set<string>();
  return named.flatMap(({ name, on }) => {
    const row = rows.find(({ id }) => id === on);
    if (!row || name === "" || seen.has(name)) return [];
    seen.add(name);
    return { name, on, lane: row.lane };
  });
}

export function viewOf(scenery: Scenery, stage: Stage): View {
  const rows = rowsOf(scenery, stage);
  return { rows, links: linksOf(rows, stage), tips: tipsOf(scenery, rows, stage.tip), cards: stage.cards, draft: stage.draft };
}
