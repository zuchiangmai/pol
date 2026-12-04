import { describe, expect, it } from "vitest";
import { type Inline, type Node, render } from "../src/client/lib/ai/render.ts";
import { splitStable, tailView } from "../src/client/lib/ai/stream-md.ts";

const cites = new Set(["r1", "r2", "r6", "r9"]);

const textOf = (list: Inline[]): string =>
  list.map((x) => (x.k === "b" ? textOf(x.inl) : x.k === "cite" ? "◆" : x.k === "link" ? x.text : x.text)).join("");

const shown = (nodes: Node[]): string[] =>
  nodes.map((n) => {
    if (n.k === "code") return n.text.replace(/[`*|#-]/g, "");
    if ("items" in n) return n.items.map(textOf).join("\n");
    if (n.k === "table") return [...n.head, ...n.rows.flat()].map(textOf).join(" ");
    return textOf(n.inl);
  });

const streamed = (text: string): Node[] => {
  const { stable, tail } = splitStable(text);
  return [...render(stable, cites), ...render(tailView(tail), cites)];
};

const ANSWERS = [
  "这份是同日（2026-03-23）的**尿微量白蛋白/肌酐比（ACR）**，三项都在范围内 [r6]。\n\n**它测什么**\n尿微量白蛋白是尿里漏出的白蛋白浓度。\n\n**结果**\n- 尿微量白蛋白 10.45 mg/L [r6]\n- 尿肌酐 53.61 mg/dL [r9]\n\n三项均未超标。",
  "## 近三次血糖\n\n| 日期 | 空腹血糖 |\n|---|---|\n| 3/23 | **5.4** mmol/L |\n| 9/9 | 5.1 mmol/L [r1] |\n\n详见[说明](https://example.org/a) 和 `HbA1c`。",
  "1. 先看 **ALT**\n2. 再看 `AST` [r2]\n\n```\nALT 18 U/L\n**不是粗体**\n```\n\n> 引用一句\n\n结束。",
  "first **bold\nstill bold** and `HbA1c\nwraps` here.\n\n**注意**\n记得复查。",
  "| a | b | c |\n|---|---|---|\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n\n10. ten\n11. eleven\n\ntake\n\n1.5 mg daily, see [a](https://x.org/z) and array [1, 2].",
  "代码：\n\n```\nx = 1\n```",
];

describe("an answer drawn while it is still being written", () => {
  it("never shows a bare markdown mark at any cut, and ends drawn exactly as the whole answer", () => {
    for (const answer of ANSWERS) {
      for (let n = 1; n <= answer.length; n++) {
        const seen = shown(streamed(answer.slice(0, n)));
        for (const line of seen) {
          expect(line, `${JSON.stringify(answer.slice(0, n))}`).not.toMatch(/\*\*|`|^#|\|\s*-{2,}|\[r\d*|\]\(/m);
          expect(line, `${JSON.stringify(answer.slice(0, n))}`).not.toMatch(/^\s*\|/m);
        }
      }
      expect(streamed(answer)).toEqual(render(answer, cites));
    }
  });

  it("never takes back what it drew: neither blocks nor visible text shrink as the answer grows", () => {
    for (const answer of ANSWERS) {
      let blocks = 0;
      let chars = 0;
      for (let n = 1; n <= answer.length; n++) {
        const nodes = streamed(answer.slice(0, n));
        const seen = shown(nodes).join("").replace(/\s/g, "").length;
        const at = JSON.stringify(answer.slice(0, n));
        expect(nodes.length, at).toBeGreaterThanOrEqual(blocks);
        expect(seen, at).toBeGreaterThanOrEqual(chars);
        blocks = nodes.length;
        chars = seen;
      }
    }
  });

  it("keeps the done blocks as they are while the tail grows", () => {
    const answer = ANSWERS[0] as string;
    let before = "";
    for (let n = 1; n <= answer.length; n++) {
      const { stable } = splitStable(answer.slice(0, n));
      expect(stable.startsWith(before)).toBe(true);
      before = stable;
    }
  });

  it("draws an open code block as code while it grows, and a table only once its rule line is there", () => {
    expect(streamed("看：\n\n```\nALT 18\n**x")).toEqual([
      { k: "p", inl: [{ k: "t", text: "看：" }] },
      { k: "code", text: "ALT 18\n**x" },
    ]);
    expect(streamed("| 日期 | 值 |\n|-")).toEqual([]);
    expect(streamed("| 日期 | 值 |\n|---|---|\n| 3/23 | 5.")).toEqual([
      { k: "table", head: [[{ k: "t", text: "日期" }], [{ k: "t", text: "值" }]], rows: [] },
    ]);
  });
});
