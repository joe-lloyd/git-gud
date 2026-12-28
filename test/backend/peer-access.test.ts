import { expect, it } from "vitest";
import { judgeRequest, type PeerRequest, type PeerVerdict } from "../../src/main/peer-access";

const write: PeerRequest = {
  method: "pull",
  access: "write",
  isHostReadOnly: false,
  isDeviceReadOnly: false,
  granted: [],
  blocked: [],
};

it.each<{ name: string; request: PeerRequest; verdict: PeerVerdict }>([
  { name: "runs a write from a full device", request: write, verdict: "run" },
  { name: "runs a read for a read-only device on a read-only host", request: { ...write, access: "read", isHostReadOnly: true, isDeviceReadOnly: true }, verdict: "run" },
  { name: "refuses a method that is not on either list", request: { ...write, access: "denied", granted: ["pull"] }, verdict: "not-remote" },
  { name: "refuses a granted write on a read-only host", request: { ...write, isHostReadOnly: true, isDeviceReadOnly: true, granted: ["pull"] }, verdict: "host-read-only" },
  { name: "refuses a read-only device without that exact grant", request: { ...write, isDeviceReadOnly: true, granted: ["push"] }, verdict: "device-read-only" },
  { name: "restricts a read-only device with the grant", request: { ...write, isDeviceReadOnly: true, granted: ["push", "pull"] }, verdict: "run-restricted" },
  { name: "refuses a granted write the host blocks", request: { ...write, isDeviceReadOnly: true, granted: ["pull"], blocked: ["pull"] }, verdict: "blocked" },
])("$name", ({ request, verdict }) => {
  expect(judgeRequest(request)).toBe(verdict);
});
