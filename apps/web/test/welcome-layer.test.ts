// The welcome (desk.css) and the loading page (index.html) are two fixed layers over the whole window. The loading
// page has no welcome state (landing.ts): it lands and fades first, and the welcome is what it fades to. So the
// welcome stays under it, and takes the desktop's colours, not the loading page's night. This reads the two
// stylesheets, as the page is not started in these tests.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const web = join(import.meta.dirname, "..");
const read = (file: string): string => readFileSync(join(web, file), "utf8");
/** The z-index in the first rule whose selector is exactly `selector`. */
const zOf = (css: string, selector: string): number => {
  const at = css.search(new RegExp(`^\\s*${selector.replace(/[.#]/g, "\\$&")} \\{`, "m"));
  return Number(/z-index:\s*(\d+)/.exec(css.slice(at, css.indexOf("}", at)))?.[1]);
};

test("the welcome is under the loading page, and does not take its night colours", () => {
  const landing = zOf(read("index.html"), "#landing");
  const welcome = zOf(read("src/desk.css"), ".welcome");
  expect(landing).toBe(40);
  expect(welcome).toBeLessThan(landing);
  expect(read("src/desk.css")).not.toMatch(/data-landing-night[^{]*\.welcome/);
  expect(read("src/landing.ts")).toMatch(/const welcome = false;/);
});
