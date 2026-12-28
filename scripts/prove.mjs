import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

const VERSION = "4.11.0";
const BUILDS = {
  "linux-x64": { name: "x64-ubuntu-22.04", sha256: "a46a9ff7cdd720f7955854c78e95df13f4cfe6b80691b05f8654fe19e8267179" },
  "darwin-arm64": { name: "arm64-macos-13", sha256: "c90c75e7d5db9c6ccbb7127840dfe43f0ac938b039a7ebed146d8ead383a572f" },
  "darwin-x64": { name: "x64-macos-13", sha256: "5fc0de946c5b2fad33f16bd22a5b06f4fd0dfa7f6d770284237e3f1f3ca9f73d" },
};
const CACHE = join(homedir(), ".cache", "dafny");
const PROOF_LIST = "LemmaScript-files.txt";

function succeeds(command, args, cwd) {
  const { error, status } = spawnSync(command, args, { cwd, stdio: "ignore" });
  return error === undefined && status === 0;
}

function unpack(folder) {
  const unpacked =
    succeeds("unzip", ["-q", "dafny.zip"], folder) || succeeds("python3", ["-I", "-m", "zipfile", "-e", "dafny.zip", "."], folder);
  if (!unpacked) throw new Error("Unpacking Dafny needs unzip or python3.");
  rmSync(join(folder, "dafny.zip"));
  const solvers = join(folder, "dafny", "z3", "bin");
  const programs = [join(folder, "dafny", "dafny"), ...readdirSync(solvers).map((name) => join(solvers, name))];
  for (const program of programs) chmodSync(program, 0o755);
}

async function download(build) {
  const response = await fetch(`https://github.com/dafny-lang/dafny/releases/download/v${VERSION}/dafny-${VERSION}-${build.name}.zip`);
  if (!response.ok) throw new Error(`Downloading Dafny failed with status ${response.status}.`);
  const zip = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(zip).digest("hex") !== build.sha256) throw new Error("The Dafny download does not match its pinned hash.");
  return zip;
}

async function dafnyFolder() {
  const target = join(CACHE, VERSION);
  if (existsSync(target)) return join(target, "dafny");
  const platform = `${process.platform}-${process.arch}`;
  const build = BUILDS[platform];
  if (build === undefined) throw new Error(`No pinned Dafny build for ${platform}. Run the proofs on Linux x64 or macOS.`);
  const zip = await download(build);
  mkdirSync(CACHE, { recursive: true });
  const scratch = mkdtempSync(join(CACHE, "download-"));
  try {
    writeFileSync(join(scratch, "dafny.zip"), zip);
    unpack(scratch);
    if (!existsSync(target)) renameSync(scratch, target);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return join(target, "dafny");
}

function filesWithContracts() {
  const { source } = JSON.parse(readFileSync("architecture.json", "utf8"));
  if (!existsSync(source)) return [];
  return readdirSync(source, { recursive: true })
    .filter((name) => /\.tsx?$/.test(name))
    .map((name) => join(source, name))
    .filter((file) => /^\s*\/\/@ (verify|requires|ensures)\b/m.test(readFileSync(file, "utf8")));
}

function listedFiles() {
  if (!existsSync(PROOF_LIST)) return [];
  return readFileSync(PROOF_LIST, "utf8")
    .split("\n")
    .map((line) => line.trim().split(/\s+/)[0])
    .filter((file) => file !== "" && !file.startsWith("#"));
}

async function lsc(args) {
  const path = [await dafnyFolder(), process.env.PATH].join(delimiter);
  const { error, status } = spawnSync("lsc", args, { stdio: "inherit", env: { ...process.env, PATH: path } });
  if (error?.code === "ENOENT") throw new Error("Install the prover first: pnpm add -D --ignore-scripts lemmascript");
  if (error !== undefined) throw error;
  return status ?? 1;
}

async function prove() {
  const [command, ...files] = process.argv.slice(2);
  if (command !== undefined) return lsc([command, "--backend=dafny", ...files]);
  const listed = listedFiles();
  const unlisted = filesWithContracts().filter((file) => !listed.includes(file));
  if (unlisted.length > 0) throw new Error(`Nothing proves these contracts. Add the files to ${PROOF_LIST}:\n${unlisted.join("\n")}`);
  if (listed.length > 0) return lsc(["check", "--backend=dafny", "--slow"]);
  console.log("No contracts to prove.");
  return 0;
}

try {
  process.exitCode = await prove();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
