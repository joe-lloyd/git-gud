import { splitUnifiedDiff, type DiffSlice } from "../forge";
import type { CommitFacts, DiffLine, FileChange, FileStatus } from "./types";

const FIELD = "\u{1F}";
const RECORD = "\u{1E}";
const HEAD_END = "\u{1D}";
const MAX_LINES_PER_FILE = 40;

export const COMMIT_FORMAT = `%x1e${["%H", "%P", "%an", "%at", "%s", "%b"].join("%x1f")}%x1d`;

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
  return raw.split(RECORD).slice(1).map((record) => {
    const [head = "", patch = ""] = record.split(HEAD_END, 2);
    const [sha = "", parents = "", author = "", authoredAt = "", subject = "", body = ""] = head.split(FIELD);
    return {
      sha,
      parents: parents.split(" ").filter(Boolean),
      author,
      authoredAt: Number(authoredAt),
      subject,
      body: body.trim(),
      files: splitUnifiedDiff(patch).map((slice) => parseFile(slice)),
    };
  });
}
