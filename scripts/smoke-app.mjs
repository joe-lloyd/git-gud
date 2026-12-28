import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const PORT = 9333;
const DEADLINE_MS = 60_000;
const READY = "document.querySelector('.welcome-logo, .tab-home') !== null && typeof window.gitApi?.getLog === 'function'";

const [executable, ...extraArguments] = process.argv.slice(2);
if (!executable) {
  console.error("usage: smoke-app <packaged executable> [arguments]");
  process.exit(2);
}

const app = spawn(
  executable,
  [`--remote-debugging-port=${PORT}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), "gitgud-smoke-"))}`, ...extraArguments],
  { stdio: ["ignore", "inherit", "inherit"] },
);

function fail(reason) {
  console.error(reason);
  app.kill();
  process.exit(1);
}

app.once("exit", (code, signal) => fail(`The app exited with ${code ?? signal}.`));
setTimeout(() => fail("The app started but never showed its window."), DEADLINE_MS);

async function pageAddress() {
  const response = await fetch(`http://127.0.0.1:${PORT}/json`).catch(() => undefined);
  const targets = response ? await response.json() : [];
  return targets.find(({ type, url }) => type === "page" && url.includes("index.html"))?.webSocketDebuggerUrl;
}

async function evaluate(address, expression) {
  const socket = new WebSocket(address);
  const answer = Promise.withResolvers();
  socket.addEventListener("open", () => socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression } })));
  socket.addEventListener("message", ({ data }) => answer.resolve(JSON.parse(data).result?.result?.value));
  socket.addEventListener("error", () => answer.resolve(undefined));
  const value = await answer.promise;
  socket.close();
  return value;
}

async function appIsReady() {
  const address = await pageAddress();
  return address !== undefined && (await evaluate(address, READY)) === true;
}

while (!(await appIsReady())) await sleep(250);
console.log("The packaged app started and showed its window.");
app.removeAllListeners("exit");
app.kill();
process.exit(0);
