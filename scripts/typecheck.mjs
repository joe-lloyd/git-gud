import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const PROJECTS = ["tsconfig.node.json", "tsconfig.web.json", "apps/companion/tsconfig.json"];
const BASELINE = "lint/type-baseline.json";
const DIAGNOSTIC = /^(?<file>[^(\s][^(]*)\(\d+,\d+\): error (?<code>TS\d+):/;

function diagnose(project) {
  const run = spawnSync("tsrs", ["-p", project, "--noEmit", "--pretty", "false"], {
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  if (run.error) throw run.error;
  const found = [];
  for (const line of run.stdout.split("\n")) {
    const match = DIAGNOSTIC.exec(line);
    if (match) found.push({ key: `${match.groups.file} ${match.groups.code}`, place: line.slice(0, line.indexOf(": ")), text: line });
    else if (line !== "" && found.length > 0) found.at(-1).text += `\n${line}`;
    else if (line !== "") found.push({ key: `${project} setup`, place: line, text: line });
  }
  if (run.status !== 0 && found.length === 0) found.push({ key: `${project} crash`, place: project, text: run.stderr });
  return found;
}

function oncePerPlace(diagnostics) {
  return [...new Map(diagnostics.map((diagnostic) => [`${diagnostic.key} ${diagnostic.place}`, diagnostic])).values()];
}

function countByKey(diagnostics) {
  const counts = {};
  for (const { key } of diagnostics) counts[key] = (counts[key] ?? 0) + 1;
  return counts;
}

function sorted(counts) {
  return Object.fromEntries(Object.entries(counts).toSorted(([a], [b]) => (a < b ? -1 : 1)));
}

const diagnostics = oncePerPlace(PROJECTS.flatMap(diagnose));
const counts = countByKey(diagnostics);

if (!existsSync(BASELINE)) {
  writeFileSync(BASELINE, `${JSON.stringify(sorted(counts), null, 2)}\n`);
  console.log(`Recorded ${diagnostics.length} type errors in ${BASELINE}.`);
  process.exit(0);
}

const recorded = JSON.parse(readFileSync(BASELINE, "utf8"));
const grown = Object.keys(counts).filter((key) => counts[key] > (recorded[key] ?? 0));
const shrunk = Object.keys(recorded).filter((key) => (counts[key] ?? 0) < recorded[key]);

for (const key of grown) {
  console.error(`${key}: ${counts[key]} errors, ${recorded[key] ?? 0} recorded`);
  for (const { text } of diagnostics.filter((diagnostic) => diagnostic.key === key)) console.error(`  ${text}`);
}

if (process.argv.includes("--prune")) {
  const kept = Object.entries(recorded).map(([key, count]) => [key, Math.min(count, counts[key] ?? 0)]);
  writeFileSync(BASELINE, `${JSON.stringify(sorted(Object.fromEntries(kept.filter(([, count]) => count > 0))), null, 2)}\n`);
  console.log(`Pruned ${shrunk.length} entries from ${BASELINE}.`);
} else if (shrunk.length > 0) {
  console.error(`${shrunk.length} recorded type errors are fixed. Run: pnpm typecheck --prune`);
  for (const key of shrunk) console.error(`  ${key}: ${counts[key] ?? 0} left of ${recorded[key]}`);
  process.exitCode = 1;
}

if (grown.length > 0) process.exitCode = 1;
else if (process.exitCode !== 1) console.log("No new type errors.");
