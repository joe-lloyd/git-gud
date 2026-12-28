import { splitUnifiedDiff, type DiffSlice } from "../forge";
import { formatOf, recordsOf } from "./records";
import type { CommitFacts, DiffLine, FileChange, FileStatus } from "./types";

const MAX_LINES_PER_FILE = 40;
const MAX_LINES_PER_MESSAGE = 60;
const LONGEST_SUBJECT = 300;
const FIELDS = ["%H", "%P", "%an", "%at", "%s", "%b"];

export const COMMIT_FORMAT = formatOf(FIELDS);

const STATUS: Record<DiffSlice["status"], FileStatus> = { added: "added", copied: "added", deleted: "removed", modified: "changed", renamed: "renamed" };

const MARKS = [" ", "+", "-"] as const;

function parseLine(line: string): DiffLine[] {
  const mark = MARKS.find((known) => line.startsWith(known));
  return mark === undefined ? [] : [{ mark, text: line.slice(1) }];
}

function parseFile({ path, status, patch }: DiffSlice): FileChange {
  const start = patch.search(/^@@ /m);
  const lines = start === -1 ? [] : patch.slice(start).split("\n").flatMap((line) => parseLine(line));
  return { path, status: STATUS[status], lines: lines.slice(0, MAX_LINES_PER_FILE) };
}

export function parseCommits(raw: string): CommitFacts[] {
  return recordsOf(raw, FIELDS.length).map(([sha = "", parents = "", author = "", authoredAt = "", subject = "", body = "", patch = ""]) => ({
    sha,
    parents: parents.split(" ").filter(Boolean),
    author,
    authoredAt: Number(authoredAt),
    subject: subject.slice(0, LONGEST_SUBJECT),
    body: body.trim().split("\n").slice(0, MAX_LINES_PER_MESSAGE).join("\n"),
    files: splitUnifiedDiff(patch).map((slice) => parseFile(slice)),
  }));
}
