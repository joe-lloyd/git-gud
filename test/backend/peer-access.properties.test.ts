import { array, assert, boolean, constant, property, record, string } from "fast-check";
import { expect, it } from "vitest";
import { judgeRequest } from "../../src/main/peer-access";

it("never runs a write on a read-only host, whatever the device was granted", async () => {
  const request = record({
    method: string(),
    access: constant("write" as const),
    isHostReadOnly: constant(true),
    isDeviceReadOnly: boolean(),
    granted: array(string()),
    blocked: array(string()),
  });
  await assert(property(request, (write) => {
    expect(judgeRequest(write)).toBe("host-read-only");
  }));
});
