import { describe, expect, it } from "vitest";
import { imageShare, type TextRun, textLines, usable } from "../src/client/lib/health/ocr/pdf-text.ts";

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

const pdfOf = (content: string): Uint8Array => {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const at: number[] = [];
  objs.forEach((o, i) => {
    at.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(out);
};
const header = "BT /F1 12 Tf 40 760 Td (Laboratory report page 1 of 1 printed 2026-12-01) Tj ET";
const image = (w: number, h: number) => `q ${w} 0 0 ${h} 40 40 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \x80 EI Q`;

describe("imageShare", () => {
  const share = async (content: string) => {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = pdfjs.getDocument({ data: pdfOf(content), verbosity: 0 });
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const v = page.getViewport({ scale: 1 });
    const s = imageShare(await page.getOperatorList(), pdfjs.OPS, v.width * v.height);
    await task.destroy();
    return s;
  };

  it("sees a results table drawn as an image under a text header", async () => {
    const s = await share(`${header}\n${image(520, 640)}`);
    expect(s).toBeGreaterThan(0.6);
  });

  it("sees a logo as a small part of a text page", async () => {
    const s = await share(`${header}\n${image(60, 40)}`);
    expect(s).toBeLessThan(0.05);
  });

  it("counts the repeated and grouped draws pdf.js may fold small images into", async () => {
    const { OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const strip = [500, 0, 0, 18, 40, 40];
    const at = new Float32Array(Array.from({ length: 40 }, (_, i) => [40, 40 + i * 18]).flat());
    const page = 600 * 800;
    const one = (fn: number, args: unknown[]) => imageShare({ fnArray: [fn], argsArray: [args] }, OPS, page);
    expect(one(OPS.paintImageXObjectRepeat, ["img", 500, 18, at])).toBeCloseTo(0.75);
    expect(one(OPS.paintImageMaskXObjectRepeat, [{}, 500, 0, 0, 18, at])).toBeCloseTo(0.75);
    expect(one(OPS.paintInlineImageXObjectGroup, [{}, Array.from({ length: 40 }, () => ({ transform: strip }))])).toBeCloseTo(0.75);
    expect(one(OPS.paintImageMaskXObjectGroup, [Array.from({ length: 40 }, () => ({ transform: strip }))])).toBeCloseTo(0.75);
  });

  it("sees no image on a text-only page", async () => {
    expect(await share(header)).toBe(0);
  });
});
