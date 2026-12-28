export type ChangeKind = "commit" | "amend" | "pick" | "revert" | "merge" | "update" | "rebase" | "reset" | "start";

export interface ChangeSummary {
  id: string;
  kind: ChangeKind;
  branch: string;
  title: string;
  actor: string | null;
  at: number;
  before: string | null;
  after: string;
  action: string;
  onto: string;
}

export type DiffMark = " " | "+" | "-";

export interface DiffLine {
  mark: DiffMark;
  text: string;
}

export type FileStatus = "added" | "changed" | "removed" | "renamed";

export interface FileChange {
  path: string;
  status: FileStatus;
  lines: DiffLine[];
}

export interface CommitFacts {
  sha: string;
  parents: string[];
  author: string;
  authoredAt: number;
  subject: string;
  body: string;
  files: FileChange[];
}

export interface NamedCommits {
  name: string;
  commits: CommitFacts[];
}

export interface ChangeFacts {
  summary: ChangeSummary;
  before: CommitFacts[];
  after: CommitFacts[];
  context: CommitFacts[];
  upstream: NamedCommits;
  other: NamedCommits;
  trunk: { name: string; sha: string; fork: string };
  isCut: boolean;
}

export type Lane = 0 | 1 | 2;

export interface Row {
  id: string;
  lane: Lane;
}

export interface Link {
  child: string;
  parent: string;
  shape: "chain" | "fork" | "merge";
}

export interface Tip {
  name: string;
  on: string;
  lane: Lane;
}

export interface Card {
  subject: string;
  author: string;
  sha: string;
}

export interface View {
  rows: Row[];
  links: Link[];
  tips: Tip[];
  cards: Record<string, Card>;
  draft: string;
}

export type Motion = "add" | "copy" | "drop" | "fold" | "mark" | "move" | "word";

export interface Detail {
  title: string;
  card: string;
  files: FileChange[];
}

export interface Step {
  motion: Motion;
  caption: string;
  view: View;
  hot: string[];
  target: string;
  words: Record<string, DiffLine[]>;
  detail: Detail;
  length: number;
}

export interface Replay {
  start: View;
  steps: Step[];
}
