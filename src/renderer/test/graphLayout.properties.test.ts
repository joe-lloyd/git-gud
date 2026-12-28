import { expect, it } from "vitest";
import { array, assert, nat, property, record, type Arbitrary } from "fast-check";
import { assignLanes, type LaneRow } from "../../../apps/companion/src/net/lanes";
import type { CommitNode } from "../../preload";
import { buildGraphLayout, type GraphNode, type ParentConnection } from "../components/Graph/graphLayout";

const shaOf = (row: number) => `c${String(row)}`;

const commit = (row: number, parentRows: number[]): CommitNode => ({
  sha: shaOf(row),
  shortSha: shaOf(row),
  message: "",
  author: "",
  email: "",
  date: "",
  timestamp: 0,
  refs: [],
  parents: [...new Set(parentRows)].map((parent) => shaOf(parent)),
});

const shape = record({ parentDistances: array(nat(6), { maxLength: 3 }) });
const history: Arbitrary<CommitNode[]> = array(shape, { minLength: 1, maxLength: 25 }).map((rows) =>
  rows.map(({ parentDistances }, row) => {
    const parentRows = parentDistances.map((distance) => row + 1 + distance);
    return commit(
      row,
      parentRows.filter((parent) => parent < rows.length),
    );
  }),
);

const lineLane = (node: GraphNode, { type, parentLane }: ParentConnection) => (type === "merge" ? parentLane : node.lane);

function commitsCrossedBy(nodes: GraphNode[], node: GraphNode): string[] {
  return node.parentConnections.flatMap((connection) =>
    nodes
      .slice(node.row + 1, connection.parentRow)
      .filter(({ lane }) => lane === lineLane(node, connection))
      .map((crossed) => `${node.commit.sha} runs through ${crossed.commit.sha}`),
  );
}

const linesLeaving = ({ lane, toBottom, through, forks }: LaneRow) => new Set([...through, ...forks, ...(toBottom ? [lane] : [])]);
const linesArriving = ({ lane, fromTop, through, joins }: LaneRow) => new Set([...through, ...joins, ...(fromTop ? [lane] : [])]);

it("draws no line through a commit it does not belong to, in any history", async () => {
  await assert(
    property(history, (commits) => {
      const nodes = buildGraphLayout(commits);
      expect(nodes.flatMap((node) => commitsCrossedBy(nodes, node))).toEqual([]);
    }),
  );
});

it("points every connection at the lane and row its parent ended up in", async () => {
  await assert(
    property(history, (commits) => {
      const nodes = buildGraphLayout(commits);
      const places = new Map(nodes.map(({ commit: { sha }, lane, row }) => [sha, { lane, row }]));
      const connections = nodes.flatMap(({ parentConnections }) => parentConnections);
      const drawn = connections.map(({ parentLane, parentRow }) => ({ lane: parentLane, row: parentRow }));
      expect(drawn).toEqual(connections.map(({ parentSha }) => places.get(parentSha)));
    }),
  );
});

it("connects every line on the phone to the row below it", async () => {
  await assert(
    property(history, (commits) => {
      const rows = assignLanes(commits);
      const leaving = rows.map((row) => linesLeaving(row));
      expect(rows.map((row) => linesArriving(row))).toEqual([new Set(), ...leaving.slice(0, -1)]);
      expect(leaving.at(-1)).toEqual(new Set());
    }),
  );
});
