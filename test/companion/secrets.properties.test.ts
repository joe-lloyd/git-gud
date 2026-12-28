import { createHmac } from "node:crypto";
import { expect, it } from "vitest";
import { array, assert, constantFrom, property, string, stringMatching, tuple, uint8Array } from "fast-check";
import { hex, hmacSha256, pairingProof as proofOnPhone, utf8 } from "../../apps/companion/src/net/sha256";
import { redactAuthArgs, scrubSecrets } from "../../src/main/git-service";
import { pairingProof as proofOnDesktop } from "../../src/main/peer-protocol";

const credential = stringMatching(/^[A-Za-z0-9+/]{16,40}={0,2}$/);
const host = constantFrom("https://github.com/", "https://gitlab.example.com:8443/", "https://bitbucket.org/");
const plainArgument = constantFrom("push", "fetch", "--all", "origin", "refs/tags/v1", "core.autocrlf=false");
const logins = array(tuple(host, credential), { minLength: 1, maxLength: 3 });

const loginArguments = (url: string, token: string) => ["-c", `http.${url}.extraheader=AUTHORIZATION: basic ${token}`];

it("keeps every credential out of the arguments and output that git activity shows", async () => {
  await assert(
    property(logins, array(plainArgument), string(), (signedIn, rest, noise) => {
      const { args, secrets } = redactAuthArgs([...signedIn.flatMap(([url, token]) => loginArguments(url, token)), ...rest]);
      const output = signedIn.map(([, token]) => `${noise} sent AUTHORIZATION: basic ${token} and ${token}`).join("\n");
      const shown = `${args.join(" ")}\n${scrubSecrets(output, secrets)}`;
      expect(signedIn.filter(([, token]) => shown.includes(token))).toEqual([]);
      expect(args.slice(signedIn.length * 2)).toEqual(rest);
    }),
  );
});

it("signs any message on the phone exactly as Node does", async () => {
  await assert(
    property(uint8Array({ maxLength: 200 }), uint8Array({ maxLength: 300 }), (key, message) => {
      expect(hex(hmacSha256(key, message))).toBe(createHmac("sha256", key).update(message).digest("hex"));
    }),
  );
});

it("encodes any text on the phone exactly as Node does", async () => {
  await assert(
    property(string({ unit: "binary" }), (text) => {
      expect(hex(utf8(text))).toBe(Buffer.from(text, "utf8").toString("hex"));
    }),
  );
});

it("gives the phone and the desktop the same pairing proof", async () => {
  await assert(
    property(stringMatching(/^\d{6}$/), stringMatching(/^([0-9a-f]{2}:){31}[0-9a-f]{2}$/), (code, fingerprint) => {
      expect(proofOnPhone(code, fingerprint)).toBe(proofOnDesktop(code, fingerprint));
    }),
  );
});
