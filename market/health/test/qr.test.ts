import { unbase32 } from "@pol/health-kit/account";
import { describe, expect, it } from "vitest";
import { encodeIdentity } from "../src/client/lib/health/proto/qr.ts";

const uid = `${"0123456789abcdef".repeat(4)}`;
const pk = Uint8Array.from({ length: 32 }, (_, i) => i * 7 + 1);

describe("identity QR text SBH1 (protocol 1)", () => {
  it("is 122 uppercase alphanumeric characters", () => {
    const s = encodeIdentity(uid, pk);
    expect(s).toHaveLength(122);
    expect(s).toMatch(/^SBH1:[0-9A-F]{64}:[A-Z2-7]{52}$/);
  });

  it("carries the uid in upper case and the key in base32", () => {
    const [, id, key] = encodeIdentity(uid, pk).split(":");
    expect(id).toBe(uid.toUpperCase());
    expect(unbase32(key ?? "", 32)).toEqual(pk);
  });

  it("refuses to encode a bad uid or key", () => {
    expect(() => encodeIdentity(uid.slice(1), pk)).toThrow();
    expect(() => encodeIdentity(uid.toUpperCase(), pk)).toThrow();
    expect(() => encodeIdentity(uid, pk.slice(1))).toThrow();
  });
});
