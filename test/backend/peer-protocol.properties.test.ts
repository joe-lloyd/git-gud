import { expect, it } from "vitest";
import { array, assert, constant, constantFrom, integer, ipV4, oneof, property, record, string, stringMatching, tuple, type Arbitrary } from "fast-check";
import {
  encodeBeaconString,
  encodeRelayFrame,
  encodeSseEvent,
  ipInCidr,
  makePeerRepoPath,
  pairingQrPayload,
  parseBeacon,
  parseHostPort,
  parsePairingQr,
  parsePeerRepoPath,
  parseRelayFrame,
  parseRelayUrl,
  relayRouteFor,
  SseParser,
  type PairingQrPayload,
  type PeerEvent,
  type RelayFrame,
} from "@gitgud/peer-protocol";

const text = string({ unit: "binary" });
const peerId = stringMatching(/^[0-9a-f]{8,64}$/);
const port = integer({ min: 1, max: 65_535 });
const hostName = stringMatching(/^[a-z][a-z0-9-]{0,20}(\.[a-z][a-z0-9]{1,8}){0,3}$/);
const nameOrIpV4 = oneof(hostName, ipV4());
const ipV6 = array(stringMatching(/^[0-9a-f]{1,4}$/), { minLength: 8, maxLength: 8 }).map((groups) => groups.join(":"));
const fingerprintHex = stringMatching(/^[0-9A-F]{64}$/);
const folder = stringMatching(/^[^/\\\0]{1,12}$/u);
const folders = array(folder, { minLength: 1, maxLength: 5 }).map((names) => names.join("/"));

const remotePath = oneof(
  folders.filter((path) => !/^[a-z]:/i.test(path)).map((path) => `/${path}`),
  tuple(constantFrom("C", "d"), folders).map(([drive, path]) => `${drive}:/${path}`),
  folders.map((path) => `//wsl$/${path}`),
);

const peerEvent: Arbitrary<PeerEvent> = oneof(
  text.map((repoPath): PeerEvent => ({ type: "repo-changed", repoPath })),
  text.map((repoPath): PeerEvent => ({ type: "gitignore-changed", repoPath })),
  text.map((activity): PeerEvent => ({ type: "activity", record: activity })),
  constant<PeerEvent>({ type: "ping" }),
);

const relayFrame: Arbitrary<RelayFrame> = oneof(
  tuple(peerId, text, text).map(([id, token, name]): RelayFrame => ({ t: "register", peerId: id, token, fph: token, name })),
  tuple(peerId, text).map(([id, conn]): RelayFrame => ({ t: "accept", conn, peerId: id, token: conn })),
  text.map((error): RelayFrame => ({ t: "error", error })),
  constant<RelayFrame>({ t: "pong" }),
);

const fingerprint = fingerprintHex.map((hex) => (hex.match(/../g) ?? []).join(":"));
const alternatives = array(hostName, { minLength: 1, maxLength: 4 });
const machineName = string({ unit: "grapheme", minLength: 1 });
const pairing: Arbitrary<PairingQrPayload> = record(
  { host: hostName, port, fingerprint, code: stringMatching(/^\d{6}$/), alts: alternatives, relay: hostName, name: machineName },
  { requiredKeys: ["host", "port", "fingerprint", "code"] },
);

const joined = (host: string, onPort: number) => `${host}:${String(onPort)}`;

function withBitFlipped(ip: string, bit: number): string {
  const flipped = ip.split(".").map((part, index) => (index === Math.floor(bit / 8) ? Number(part) ^ (0x80 >> (bit % 8)) : part));
  return flipped.join(".");
}

function chunksOf(stream: string, size: number): string[] {
  return Array.from({ length: Math.ceil(stream.length / size) }, (_, index) => stream.slice(index * size, (index + 1) * size));
}

function received(stream: string, chunkSize: number): PeerEvent[] {
  const parser = new SseParser();
  return chunksOf(stream, chunkSize).flatMap((chunk) => parser.feed(chunk));
}

it("reads back any repository path it put in a peer address", async () => {
  await assert(
    property(peerId, remotePath, (id, path) => {
      expect(parsePeerRepoPath(makePeerRepoPath(id, path))).toEqual({ peerId: id, remotePath: path });
    }),
  );
});

it("gives a Windows path the same peer address whichever slash it was written with", async () => {
  await assert(
    property(peerId, folders, (id, path) => {
      expect(makePeerRepoPath(id, `C:\\${path.replaceAll("/", "\\")}`)).toBe(makePeerRepoPath(id, `C:/${path}`));
    }),
  );
});

it("delivers the events that were sent, however the network splits them", async () => {
  await assert(
    property(array(peerEvent, { maxLength: 6 }), integer({ min: 1, max: 40 }), constantFrom("\n", "\r\n"), (events, chunkSize, lineEnd) => {
      const stream = events.map((event) => encodeSseEvent(event)).join("");
      expect(received(stream.split("\n").join(lineEnd), chunkSize)).toEqual(events);
    }),
  );
});

it("reads back any relay frame it wrote, on one line", async () => {
  await assert(
    property(relayFrame, (frame) => {
      const line = encodeRelayFrame(frame);
      expect(line.indexOf("\n")).toBe(line.length - 1);
      expect(parseRelayFrame(line)).toEqual(frame);
    }),
  );
});

it("reads back any discovery beacon", async () => {
  const beacon = record({ peerId, name: string({ unit: "binary", maxLength: 32 }), port, version: text });
  await assert(
    property(beacon, (sent) => {
      const datagram = encodeBeaconString(sent);
      expect(parseBeacon(datagram)).toEqual({ t: "gitgud-peer", v: 1, ...sent });
    }),
  );
});

it("reads back everything in a pairing code", async () => {
  await assert(
    property(pairing, (sent) => {
      const code = pairingQrPayload(sent);
      expect(parsePairingQr(code)).toEqual(sent);
    }),
  );
});

it("finds the machine again in any relay route it built", async () => {
  const relayRoute = record({ host: hostName, port, peerId, fingerprint: fingerprintHex });
  await assert(
    property(relayRoute, (route) => {
      const relay = `relay://${joined(route.host, route.port)}#${route.fingerprint}`;
      const dialled = String(relayRouteFor(relay, route.peerId));
      expect(parseRelayUrl(dialled)).toEqual(route);
    }),
  );
});

it("splits any host and port that were joined, IPv6 included", async () => {
  await assert(
    property(nameOrIpV4, ipV6, port, (host, v6, onPort) => {
      const plain = joined(host, onPort);
      const bracketed = joined(`[${v6}]`, onPort);
      expect(parseHostPort(plain)).toEqual({ host, port: onPort });
      expect(parseHostPort(bracketed)).toEqual({ host: v6, port: onPort });
    }),
  );
});

it("matches an address range exactly when the network bits agree", async () => {
  await assert(
    property(ipV4(), integer({ min: 0, max: 31 }), integer({ min: 0, max: 32 }), (address, changedBit, bits) => {
      const neighbour = withBitFlipped(address, changedBit);
      expect(ipInCidr(address, `${address}/${String(bits)}`)).toBe(true);
      expect(ipInCidr(neighbour, `${address}/${String(bits)}`)).toBe(changedBit >= bits);
    }),
  );
});
