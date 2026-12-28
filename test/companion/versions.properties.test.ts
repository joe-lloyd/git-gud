import { expect, it } from "vitest";
import { array, assert, constantFrom, nat, oneof, option, property, tuple } from "fast-check";
import { compareVersions as compareOnPhone, newerApk, parseReleases } from "../../apps/companion/src/apkRelease";
import { compareVersions as compareOnDesktop, pickRelease } from "../../src/main/update-channel";

const prereleasePart = oneof(
  nat(12).map(String),
  constantFrom("dev", "alpha", "beta", "rc"),
);
const prerelease = array(prereleasePart, { minLength: 1, maxLength: 3 }).map((parts) => `-${parts.join(".")}`);
const version = tuple(nat(3), nat(3), nat(12), option(prerelease, { nil: "" })).map(
  ([major, minor, patch, suffix]) => `${[major, minor, patch].join(".")}${suffix}`,
);

const releaseOf = (name: string) => ({
  tag_name: `v${name}`,
  prerelease: name.includes("-"),
  assets: [{ name: `Git-Gud-Companion-${name}.apk`, browser_download_url: "https://example.test/apk", size: 1 }],
});

const channelOf = (current: string) => (current.includes("-") ? "dev" : "stable");
const ifNewer = (tag: string | undefined, current: string) => (tag !== undefined && compareOnDesktop(tag, current) > 0 ? tag : undefined);

it("orders any two versions the same way on the phone and the desktop", async () => {
  await assert(
    property(version, version, (left, right) => {
      expect(Math.sign(compareOnPhone(left, right))).toBe(Math.sign(compareOnDesktop(left, right)));
    }),
  );
});

it("reverses the order when two versions swap, and calls only the same version equal", async () => {
  await assert(
    property(version, version, (left, right) => {
      const order = Math.sign(compareOnDesktop(left, right));
      expect(order + Math.sign(compareOnDesktop(right, left))).toBe(0);
      expect(order === 0).toBe(left === right);
    }),
  );
});

it("keeps any three versions in one consistent order", async () => {
  await assert(
    property(tuple(version, version, version), (versions) => {
      const [low, middle, high] = versions.toSorted(compareOnDesktop);
      expect(compareOnDesktop(String(low), String(middle))).toBeLessThanOrEqual(0);
      expect(compareOnDesktop(String(middle), String(high))).toBeLessThanOrEqual(0);
      expect(compareOnDesktop(String(low), String(high))).toBeLessThanOrEqual(0);
    }),
  );
});

it("offers the phone the release the desktop would pick, and only when it is newer", async () => {
  await assert(
    property(array(version, { minLength: 1, maxLength: 8 }), version, (published, current) => {
      const releases = published.map((name) => releaseOf(name));
      const newest = pickRelease(releases, channelOf(current))?.tag_name;
      const offered = newerApk(parseReleases(releases), current)?.tag;
      expect(offered).toBe(ifNewer(newest, current));
    }),
  );
});
