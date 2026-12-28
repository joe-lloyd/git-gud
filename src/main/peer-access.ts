import type { MethodAccess } from "./peer-protocol";

export interface PeerRequest {
  method: string;
  access: MethodAccess;
  isHostReadOnly: boolean;
  isDeviceReadOnly: boolean;
  granted: string[];
  blocked: string[];
}

export type PeerVerdict = "run" | "run-restricted" | "not-remote" | "host-read-only" | "device-read-only" | "blocked";

export function judgeRequest(request: PeerRequest): PeerVerdict {
  //@ verify
  //@ ensures \result === "run" || \result === "run-restricted" ==> request.access !== "denied"
  //@ ensures (\result === "run" || \result === "run-restricted") && request.access === "write" ==> !request.isHostReadOnly && !request.blocked.includes(request.method)
  //@ ensures \result === "run" && request.access === "write" ==> !request.isDeviceReadOnly
  //@ ensures \result === "run-restricted" ==> request.isDeviceReadOnly && request.granted.includes(request.method)
  //@ ensures request.access === "read" ==> \result === "run"
  //@ ensures request.access === "write" && !request.isHostReadOnly && !request.blocked.includes(request.method) && !request.isDeviceReadOnly ==> \result === "run"
  //@ ensures request.access === "write" && !request.isHostReadOnly && !request.blocked.includes(request.method) && request.granted.includes(request.method) ==> \result === "run" || \result === "run-restricted"
  if (request.access === "denied") return "not-remote";
  if (request.access === "read") return "run";
  if (request.isHostReadOnly) return "host-read-only";
  if (request.isDeviceReadOnly && !request.granted.includes(request.method)) return "device-read-only";
  if (request.blocked.includes(request.method)) return "blocked";
  return request.isDeviceReadOnly ? "run-restricted" : "run";
}
