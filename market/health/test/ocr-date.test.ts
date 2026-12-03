import { describe, expect, it } from "vitest";
import { parseYmd } from "../src/client/lib/health/ocr/date.ts";

describe("report date", () => {
  it("accepts the unambiguous writings", () => {
    expect(parseYmd("2021-11-07 13:38")).toEqual({ y: 2021, m: 11, d: 7 });
    expect(parseYmd("2021年11月7日")).toEqual({ y: 2021, m: 11, d: 7 });
    expect(parseYmd("2021/1/7")).toEqual({ y: 2021, m: 1, d: 7 });
    expect(parseYmd("25/11/2021")).toEqual({ y: 2021, m: 11, d: 25 });
    expect(parseYmd("11/25/2021")).toEqual({ y: 2021, m: 11, d: 25 });
  });

  it("does not guess when day and month cannot be told apart", () => {
    expect(parseYmd("07/11/2021")).toBeNull();
    expect(parseYmd("not a date")).toBeNull();
    expect(parseYmd("2021-13-45")).toBeNull();
  });
});
