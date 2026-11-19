import { describe, expect, it } from "vitest";
import { atCount, atFromJson, atMs, atToJson, Hlc } from "../../../src/views/health/lib/health/db/hlc.ts";

describe("hybrid logical clock", () => {
  it("keeps at exact above 2^53", () => {
    const hlc = new Hlc({ now: () => 1_762_790_400_000 });
    const at = hlc.next();
    expect(at).toBe(1_762_790_400_000n * 65536n);
    expect(at > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
    expect(atMs(at)).toBe(1_762_790_400_000);
    expect(atCount(at)).toBe(0);
  });

  it("is lost as a Number, which is why it travels as a decimal string", () => {
    const at = 1_762_790_400_000n * 65536n + 3n;
    expect(BigInt(Number(at)) === at).toBe(false);
    expect(atFromJson(atToJson(at))).toBe(at);
    expect(atFromJson("0")).toBe(0n);
  });

  it("counts up inside the same millisecond", () => {
    const hlc = new Hlc({ now: () => 1_762_790_400_000 });
    const a = hlc.next();
    const b = hlc.next();
    const c = hlc.next();
    expect([atCount(a), atCount(b), atCount(c)]).toEqual([0, 1, 2]);
    expect(atMs(c)).toBe(1_762_790_400_000);
  });

  it("does not go backwards when the clock does", () => {
    let t = 1_762_790_400_000;
    const hlc = new Hlc({ now: () => t });
    const a = hlc.next();
    t -= 60_000;
    const b = hlc.next();
    t += 120_000;
    const c = hlc.next();
    expect(a < b && b < c).toBe(true);
    expect(atMs(b)).toBe(1_762_790_400_000);
    expect(atMs(c)).toBe(1_762_790_400_000 + 60_000);
  });

  it("carries into the next millisecond when the counter overflows", () => {
    const hlc = new Hlc({ now: () => 1_000, last: (1_000n << 16n) | 0xfffen });
    const a = hlc.next();
    const b = hlc.next();
    expect(atCount(a)).toBe(0xffff);
    expect(b).toBe(1_001n << 16n);
  });

  it("moves past a timestamp seen from another device", () => {
    const hlc = new Hlc({ now: () => 1_000 });
    hlc.observe(5_000n << 16n);
    expect(hlc.next() > 5_000n << 16n).toBe(true);
  });

  it("rejects a malformed or oversized at in JSON", () => {
    for (const bad of ["", "-1", "01", "1.5", "abc", "9223372036854775808", 5, null]) expect(() => atFromJson(bad), String(bad)).toThrow();
  });
});
