import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const css = readFileSync(new URL("../src/client/archive.css", import.meta.url), "utf8");

test("a tablet-sized deck gives the reader a full row before the details sidebar crowds it", () => {
  const tablet = css.match(/@container app \(width < (\d+)px\) \{\s*\.ar-bpage\.k-deck:has\(\.ar-dk-read\) \{([^}]+)\}/);
  expect(Number(tablet?.[1])).toBeGreaterThan(1024);
  expect(tablet?.[2]).toContain("grid-template-columns: minmax(0, 1fr);");
  expect(css).toMatch(/\.ar\.ar-layer:has\(\.ar-dk-read\) \{[^}]*min\(\d+%, 372px\)/);
});

test("slides stack by available reader width in both embedded and full-screen views", () => {
  expect(css).toMatch(/\.ar-dk-read \{[^}]*container: ar-reader \/ inline-size/);
  const narrow = css.match(/@container ar-reader \(width < (\d+)px\) \{\s*\.ar-dk-stage, \.ar-dk-read\.full \.ar-dk-stage \{([^}]+)\}/);
  expect(Number(narrow?.[1])).toBeGreaterThan(480);
  expect(narrow?.[2]).toContain("grid-template-columns: minmax(0, 1fr);");
});
