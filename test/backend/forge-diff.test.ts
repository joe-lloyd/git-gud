import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { splitUnifiedDiff, type DiffSlice } from "@gitgud/peer-protocol";

const EDITED = ["plain.txt", "with space b/x.txt", "café.txt", "tab\tq.txt", 'q"uote.txt', String.raw`back\slash.txt`];
const LINES = Array.from({ length: 30 }, (_, index) => `line ${String(index)}`);

function makeRepo() {
  const root = mkdtempSync(path.join(tmpdir(), "gg-diff-"));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@t.t", ...args], { cwd: root, encoding: "utf8" });
  const write = (name: string, content: string[]) => {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), content.map((line) => `${line}\n`).join(""));
  };
  git("init", "-q");
  return { root, git, write };
}

function summary({ binary, status, add, del }: DiffSlice): string {
  return `${binary ? "binary " : ""}${status} +${String(add)} -${String(del)}`;
}

it.skipIf(process.platform === "win32")("reads every kind of change the way git reports it", () => {
  const { root, git, write } = makeRepo();
  for (const name of [...EDITED, "old é.txt", "script.sh", "query.sql"]) write(name, LINES);
  write("gone.txt", ["nothing", "like", "the others"]);
  write("logo.bin", ["\0before"]);
  git("add", ".");
  git("commit", "-qm", "before");

  for (const name of EDITED) write(name, [...LINES.slice(0, 3), "-- a/plain.txt", "++ b/plain.txt", ...LINES.slice(5)]);
  write("query.sql", [...LINES, "-- a comment"]);
  write("logo.bin", ["\0after"]);
  write("new ünï.txt", ["one"]);
  write("empty.txt", []);
  mkdirSync(path.join(root, "naïve b"));
  renameSync(path.join(root, "old é.txt"), path.join(root, "naïve b/new.txt"));
  rmSync(path.join(root, "gone.txt"));
  chmodSync(path.join(root, "script.sh"), 0o755);
  git("add", "-A");

  const changes = splitUnifiedDiff(git("diff", "--cached", "-M"));
  expect(Object.fromEntries(changes.map((change) => [change.path, summary(change)]))).toEqual({
    ...Object.fromEntries(EDITED.map((name) => [name, "modified +2 -2"])),
    "query.sql": "modified +1 -0",
    "logo.bin": "binary modified +0 -0",
    "new ünï.txt": "added +1 -0",
    "empty.txt": "added +0 -0",
    "naïve b/new.txt": "renamed +0 -0",
    "gone.txt": "deleted +0 -3",
    "script.sh": "modified +0 -0",
  });
  expect(changes.find(({ status }) => status === "renamed")?.previous).toBe("old é.txt");
});
