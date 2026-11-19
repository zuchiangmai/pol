import { describe, expect, it } from "vitest";
import { decodeIdentity, encodeIdentity } from "../../../src/views/health/lib/health/proto/qr.ts";

const uid = `${"0123456789abcdef".repeat(4)}`;
const pk = Uint8Array.from({ length: 32 }, (_, i) => i * 7 + 1);

describe("identity QR text SBH1 (protocol 1)", () => {
  it("is 122 uppercase alphanumeric characters", () => {
    const s = encodeIdentity(uid, pk);
    expect(s).toHaveLength(122);
    expect(s).toMatch(/^SBH1:[0-9A-F]{64}:[A-Z2-7]{52}$/);
  });

  it("round-trips, giving the uid back in lowercase", () => {
    expect(decodeIdentity(encodeIdentity(uid, pk))).toEqual({ uid, pk });
  });

  it("rejects what is not exactly the format", () => {
    const good = encodeIdentity(uid, pk);
    const bad = [
      good.replace("SBH1", "SBH2"),
      good.slice(0, -1),
      `${good}A`,
      ` ${good}`,
      `${good}\n`,
      `${good}=`,
      good.slice(0, -1) + "1", // '1' is not in the base32 alphabet
      good.slice(0, 6) + good.slice(6, 70).toLowerCase() + good.slice(70),
      good.slice(0, -1) + "B", // last char has non-zero trailing bits
      "",
    ];
    for (const s of bad) expect(decodeIdentity(s), s).toBeNull();
  });

  it("refuses to encode a bad uid or key", () => {
    expect(() => encodeIdentity(uid.slice(1), pk)).toThrow();
    expect(() => encodeIdentity(uid.toUpperCase(), pk)).toThrow();
    expect(() => encodeIdentity(uid, pk.slice(1))).toThrow();
  });
});
