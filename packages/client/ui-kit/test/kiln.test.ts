import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const css = readFileSync(join(import.meta.dirname, "../src/kiln.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rule = (selector: string): string => {
  const at = css.indexOf(`${selector} {`);
  return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
};

test("a row that links to another app's page for an event is one shared look: a full-width, ununderlined line with a title and a muted second line", () => {
  expect(rule(".row-link")).toMatch(/display:\s*flex/);
  expect(rule(".row-link")).toMatch(/text-decoration:\s*none/);
  expect(rule(".row-link")).toMatch(/min-height:\s*44px/);
  expect(rule(".row-link:hover")).toMatch(/border-color:\s*var\(--accent\)/);
  expect(rule(".row-link:focus-visible")).toMatch(/outline:\s*2px solid var\(--accent\)/);
  expect(rule(".row-link-t")).toMatch(/flex-direction:\s*column/);
  expect(rule(".row-link-t span")).toMatch(/color:\s*var\(--muted\)/);
});
