import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const css = readFileSync(join(import.meta.dirname, "../src/client/health.css"), "utf8");

const HOSTS =
  /(?:^|[\s>+~(])(?:textarea|input|progress|details|\.h-(?:srcs|unfold|oops-more|ai-how|lib-more|scan-in)|\.ui-field-box)(?:\[[^\]]*\]|::?[a-z-]+)*$/;

function scopedSelectors(): string[] {
  const out: string[] = [];
  for (const start of css.matchAll(/^@scope \(\.health\) \{$/gm)) {
    const body = css.slice(start.index, css.indexOf("\n}", start.index));
    for (const rule of body.matchAll(/^\s*(?:@media[^{]*\{\s*)?([^@{}\n][^{}\n]*)\{/gm)) out.push(...(rule[1] ?? "").split(/,(?![^(]*\))/));
  }
  return out.map((s) => s.trim());
}

test("fields, folds and progress bars are not styled inside @scope, which Safari 26 ignores for them", () => {
  const all = scopedSelectors();
  expect(all.length).toBeGreaterThan(1_000);
  const lost = all.filter((s) => HOSTS.test(s));
  expect(lost).toEqual([]);
});
