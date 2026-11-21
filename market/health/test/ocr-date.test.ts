import { describe, expect, it } from "vitest";
import { parseYmd, reportDate } from "../src/client/lib/health/ocr/date.ts";
import type { OcrLine } from "../src/client/lib/health/ocr/types.ts";

const line = (text: string, x: number, y: number): OcrLine => ({ text, box: { x, y, w: 100, h: 24 }, score: 1 });

describe("report date", () => {
  it("accepts the unambiguous writings", () => {
    expect(parseYmd("2021-11-07 13:38")).toEqual({ y: 2021, m: 11, d: 7 });
    expect(parseYmd("2021年11月7日")).toEqual({ y: 2021, m: 11, d: 7 });
    expect(parseYmd("2021/1/7")).toEqual({ y: 2021, m: 1, d: 7 });
    expect(parseYmd("25/11/2021")).toEqual({ y: 2021, m: 11, d: 25 }); /* 日 > 12，只能是日/月 */
    expect(parseYmd("11/25/2021")).toEqual({ y: 2021, m: 11, d: 25 }); /* 月 > 12 的位置不可能，只能是月/日 */
  });

  it("does not guess when day and month cannot be told apart", () => {
    expect(parseYmd("07/11/2021")).toBeNull();
    expect(parseYmd("not a date")).toBeNull();
    expect(parseYmd("2021-13-45")).toBeNull();
  });

  it("takes the date next to a collection / report label, even in the neighbouring cell", () => {
    expect(reportDate([line("Name", 10, 10), line("Collected On", 10, 50), line(": 2021-11-07 13:38", 300, 52)])).toEqual({
      y: 2021,
      m: 11,
      d: 7,
    });
    expect(reportDate([line("采样时间 2022年3月5日", 10, 50)])).toEqual({ y: 2022, m: 3, d: 5 });
  });

  it('skips a date of birth, ignores a bare "date" label, and prefers the collection date over the report date', () => {
    expect(
      reportDate([
        line("Date of Birth", 10, 20),
        line(": 1995-03-02", 300, 20),
        line("Collected On", 10, 60),
        line(": 2021-11-07", 300, 60),
      ]),
    ).toEqual({
      y: 2021,
      m: 11,
      d: 7,
    });
    expect(reportDate([line("Date", 10, 20), line("2021-11-07", 300, 20)])).toBeNull();
    expect(reportDate([line("出生日期 1990年1月2日", 10, 20)])).toBeNull();
    expect(reportDate([line("Reported On 2021-11-09", 10, 20), line("Collected On 2021-11-07", 10, 60)])).toEqual({ y: 2021, m: 11, d: 7 });
    expect(reportDate([line("Reported On 2021-11-09", 10, 20)])).toEqual({ y: 2021, m: 11, d: 9 });
  });

  it("returns null for an ambiguous or missing date", () => {
    expect(reportDate([line("Collected On", 10, 50), line(":07/11/2021 13:38", 300, 52)])).toBeNull();
    expect(reportDate([line("5.6", 10, 50)])).toBeNull();
  });
});
