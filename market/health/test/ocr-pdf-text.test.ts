import { describe, expect, it } from "vitest";
import { type TextRun, textLines, usable } from "../src/client/lib/health/ocr/pdf-text.ts";

const run = (str: string, x: number, y: number, w = str.length * 12, h = 14): TextRun => ({ str, x, y, w, h });

describe("textLines", () => {
  it("joins runs that touch on one baseline and keeps table columns apart", () => {
    const lines = textLines([run("葡萄", 40, 110, 28), run("糖", 68, 110, 14), run("5.6", 300, 111), run("mmol/L", 480, 110)]);
    expect(lines.map((l) => l.text)).toEqual(["葡萄糖", "5.6", "mmol/L"]);
    expect(lines[0]?.box).toEqual({ x: 40, y: 96, w: 42, h: 14 });
    expect(lines.every((l) => l.score === 1)).toBe(true);
  });

  it("splits a run that the PDF wrote as one string with wide spaces", () => {
    const lines = textLines([run("葡萄糖    5.6    mmol/L", 40, 110, 22 * 10)]);
    expect(lines.map((l) => l.text)).toEqual(["葡萄糖", "5.6", "mmol/L"]);
    const xs = lines.map((l) => l.box.x);
    expect(xs[0]).toBe(40);
    expect(xs[1]).toBeGreaterThan(40 + 3 * 10);
    expect(xs[2]).toBeGreaterThan(xs[1] as number);
  });

  it("reads the radical glyphs some PDF fonts map CJK characters to as the plain characters", () => {
    expect(textLines([run("检验\u2f47期", 40, 100), run("葡萄糖\u00a0\u00a0\u00a05.6", 40, 140)]).map((l) => l.text)).toEqual([
      "检验日期",
      "葡萄糖",
      "5.6",
    ]);
  });

  it("puts lines in reading order and drops blank runs", () => {
    const lines = textLines([run("b", 40, 200), run(" ", 60, 100), run("a", 40, 100)]);
    expect(lines.map((l) => l.text)).toEqual(["a", "b"]);
  });

  it("keeps a space between Latin words written as separate runs", () => {
    expect(textLines([run("Glucose", 40, 100, 70), run("Fasting", 115, 100, 70)])[0]?.text).toBe("Glucose Fasting");
  });
});

describe("usable", () => {
  it("takes a page with enough real text", () => {
    expect(usable(textLines([run("血常规 白细胞计数 红细胞计数 血红蛋白 血小板计数", 40, 100)]))).toBe(true);
  });

  it("refuses a scan with almost no text layer", () => {
    expect(usable(textLines([run("第1页", 40, 100)]))).toBe(false);
  });

  it("refuses a text layer whose glyphs map to nothing readable", () => {
    expect(usable(textLines([run(" abcdefgh", 40, 100)]))).toBe(false);
  });
});
