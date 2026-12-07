import fc from "fast-check";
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

const arbWord = fc.constantFrom("ALT", "血糖", "mmol", "ten", "复查", "5.4", "18", "daily", "x");
const arbWords = fc.array(arbWord, { minLength: 1, maxLength: 3 }).map((w) => w.join(" "));
const arbPiece = fc.oneof(
  { weight: 4, arbitrary: arbWords },
  arbWords.map((w) => `**${w}**`),
  arbWord.map((w) => `\`${w}\``),
  fc.constantFrom("[r1]", "[r2]", "[r6]", "[r9]"),
  arbWord.map((w) => `[${w}](https://example.org/${w})`),
);
const arbLine = fc.array(arbPiece, { minLength: 1, maxLength: 4 }).map((p) => p.join(" "));
const arbCell = fc.array(arbPiece, { minLength: 1, maxLength: 2 }).map((p) => p.join(" "));

const arbParagraph = fc.array(arbLine, { minLength: 1, maxLength: 3 }).map((l) => l.join("\n"));
const arbWrappedBold = fc.tuple(arbWords, arbWords, arbWords, arbLine).map(([a, b, c, d]) => `${a} **${b}\n${c}** ${d}`);
const arbHeading = fc.tuple(fc.integer({ min: 1, max: 3 }), arbLine).map(([n, l]) => `${"#".repeat(n)} ${l}`);
const arbBullets = fc.array(arbLine, { minLength: 1, maxLength: 3 }).map((l) => l.map((x) => `- ${x}`).join("\n"));
const arbNumbered = fc
  .tuple(fc.integer({ min: 1, max: 12 }), fc.array(arbLine, { minLength: 1, maxLength: 3 }))
  .map(([from, l]) => l.map((x, i) => `${from + i}. ${x}`).join("\n"));
const arbQuote = arbLine.map((l) => `> ${l}`);
const arbFence = fc.array(arbWords, { minLength: 1, maxLength: 3 }).map((l) => `\`\`\`\n${l.join("\n")}\n\`\`\``);
const arbTable = fc
  .integer({ min: 2, max: 3 })
  .chain((cols) =>
    fc.tuple(
      fc.array(arbWord, { minLength: cols, maxLength: cols }),
      fc.array(fc.array(arbCell, { minLength: cols, maxLength: cols }), { minLength: 1, maxLength: 3 }),
    ),
  )
  .map(([head, rows]) =>
    [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n"),
  );

const arbAnswer = fc
  .array(fc.oneof(arbParagraph, arbWrappedBold, arbHeading, arbBullets, arbNumbered, arbQuote, arbFence, arbTable), {
    minLength: 1,
    maxLength: 4,
  })
  .map((blocks) => blocks.join("\n\n"));

describe("an answer drawn while it is still being written, over generated answers", () => {
  it("never shows a bare markdown mark at any cut, and once its last line ends is drawn exactly as the whole answer (fix 28e82f1a5)", () => {
    fc.assert(
      fc.property(arbAnswer, (answer) => {
        for (let n = 1; n <= answer.length; n++) {
          const at = JSON.stringify(answer.slice(0, n));
          for (const line of shown(streamed(answer.slice(0, n)))) {
            expect(line, at).not.toMatch(/\*\*|`|^#|\|\s*-{2,}|\[r\d*|\]\(/m);
            expect(line, at).not.toMatch(/^\s*\|/m);
          }
        }
        expect(streamed(`${answer}\n`)).toEqual(render(answer, cites));
      }),
      { numRuns: 100 },
    );
  });

  it("never takes back what it drew: neither blocks nor visible text shrink as the answer grows (fix 28e82f1a5)", () => {
    fc.assert(
      fc.property(arbAnswer, (answer) => {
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
      }),
      { numRuns: 100 },
    );
  });
});
