import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../src/client/base.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Every rule's selector list (split on top-level commas) and its declarations, at any depth of @layer or @media. */
function rules(text: string): { readonly selectors: readonly string[]; readonly body: string }[] {
  const out: { selectors: string[]; body: string }[] = [];
  for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const head = (m[1] ?? "").trim();
    if (head.startsWith("@")) continue;
    const selectors: string[] = [];
    let depth = 0;
    let cur = "";
    for (const ch of head) {
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (ch === "," && depth === 0) {
        selectors.push(cur.trim());
        cur = "";
      } else cur += ch;
    }
    selectors.push(cur.trim());
    out.push({ selectors, body: m[2] ?? "" });
  }
  return out;
}

describe("the base layer's field rule", () => {
  const stretching = rules(css).filter((r) => /(^|;)\s*width:\s*100%/.test(r.body));

  it("still makes a text field as wide as its column", () => {
    expect(stretching.some((r) => r.selectors.some((s) => /^input\b/.test(s)))).toBe(true);
  });

  it("leaves a checkbox and a radio button at the browser's own size", () => {
    for (const r of stretching) {
      for (const s of r.selectors.filter((x) => /^input\b/.test(x))) {
        expect(s).toMatch(/:not\([^)]*\[type="checkbox"\]/);
        expect(s).toMatch(/:not\([^)]*\[type="radio"\]/);
      }
    }
  });
});
