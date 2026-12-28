import { readFileSync } from "node:fs";

const reportPath = process.argv[2] ?? "reports/mutation.json";
const report = JSON.parse(readFileSync(reportPath, "utf8"));

const testNames = new Map();
for (const [file, { tests }] of Object.entries(report.testFiles ?? {})) {
  for (const test of tests) testNames.set(test.id, `${file}:${test.location?.start.line ?? "?"} ${test.name}`);
}

const kills = new Map([...testNames.keys()].map((id) => [id, new Set()]));
const mutants = Object.values(report.files).flatMap((file) => file.mutants);
for (const mutant of mutants) {
  for (const id of mutant.killedBy ?? []) kills.get(id)?.add(mutant.id);
}

if (report.config?.disableBail !== true) {
  console.error("Stryker stops at the first killing test by default, so later tests look redundant. Run: pnpm tests:redundant");
  process.exit(2);
}

const killed = new Set();
const keep = [];
const ranked = [...kills.entries()].sort((a, b) => b[1].size - a[1].size);
while (ranked.length > 0) {
  ranked.sort((a, b) => [...b[1]].filter((m) => !killed.has(m)).length - [...a[1]].filter((m) => !killed.has(m)).length);
  const [id, set] = ranked.shift();
  if ([...set].every((m) => killed.has(m))) {
    ranked.unshift([id, set]);
    break;
  }
  keep.push(id);
  for (const m of set) killed.add(m);
}

const zero = ranked.filter(([, set]) => set.size === 0).map(([id]) => testNames.get(id));
const covered = ranked.filter(([, set]) => set.size > 0).map(([id]) => testNames.get(id));
console.log(`${testNames.size} tests, ${keep.length} kill every mutant the suite kills.`);
console.log(`\nKill no mutant (${zero.length}):`);
for (const name of zero) console.log(`  ${name}`);
console.log(`\nKill only mutants the kept set also kills (${covered.length}):`);
for (const name of covered) console.log(`  ${name}`);
