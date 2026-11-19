import { describe, expect, it } from "vitest";
import { codeOf, luhn, parseCode } from "../../../src/views/health/lib/health/proto/code.ts";

describe("short code (protocol 3.3)", () => {
  it("builds 160010 for day 16, serial 1", () => {
    expect(codeOf(16, 1)).toBe("160010");
  });

  it("accepts the code it built, and reads day and serial back", () => {
    expect(parseCode("160010")).toEqual({ day: 16, serial: 1 });
  });
});

describe("short code validation", () => {
  it("rejects every single-digit typo", () => {
    const good = "160010";
    for (let i = 0; i < 6; i++)
      for (let d = 0; d < 10; d++) {
        if (String(d) === good[i]) continue;
        const bad = good.slice(0, i) + d + good.slice(i + 1);
        expect(parseCode(bad), bad).toBeNull();
      }
  });

  it("round-trips every day and serial boundary", () => {
    for (const day of [1, 16, 31]) for (const serial of [1, 2, 500, 999]) expect(parseCode(codeOf(day, serial))).toEqual({ day, serial });
  });

  it("rejects wrong length and non-digits", () => {
    for (const s of ["", "16001", "1600100", "16001x"]) expect(parseCode(s), s).toBeNull();
  });

  it("rejects day 00, day 32 and serial 000 even when the check digit is right", () => {
    for (const s of ["000018", "320010", "160002"]) {
      expect(luhn(s.slice(0, 5)), `${s} must be Luhn-valid`).toBe(Number(s[5]));
      expect(parseCode(s), s).toBeNull();
    }
    expect(() => codeOf(16, 1000)).toThrow();
    expect(() => codeOf(0, 1)).toThrow();
  });
});
