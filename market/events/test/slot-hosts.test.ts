import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const CSS = readFileSync(join(import.meta.dirname, "../src/client/events.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

const EMPTY_ANCHOR = [":not(:has(> :not([data-slot]), > [data-slot] > *))", ":not(:has(> :not(:empty)))"];

/** The boxes that hold nothing but another app's place, each with the rule that takes it away when the place is empty. */
const HIDES: Readonly<Record<string, string>> = {
  "ev-banner": ".ev-banner",
  "ev-strip": ".ev-strip",
  "ev-duties": ".ev-duties",
  "ev-promote-slot": ".ev-promote-slot",
  "ev-new-slot": ".ev-new-slot",
  "ev-recap": ".ev-after > ",
};

const HOSTS = [...Object.keys(HIDES), "ev-more-slot"];

const rules = (): { selector: string; body: string }[] =>
  [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((m) =>
    (m[1] ?? "").split(/,(?![^()]*\))/).map((selector) => ({ selector: selector.trim(), body: m[2] ?? "" })),
  );

test("a box around another app's place is taken away when the place holds only dsh's empty anchor", () => {
  const missing = Object.entries(HIDES).filter(
    ([, head]) =>
      !rules().some(
        ({ selector, body }) =>
          /display:\s*none/.test(body) && selector.startsWith(head) && EMPTY_ANCHOR.some((form) => selector.endsWith(form)),
      ),
  );
  expect(missing.map(([name]) => name)).toEqual([]);
});

test("no rule for such a box asks :empty, which dsh's anchor never is", () => {
  const blind = rules().filter(({ selector }) => HOSTS.some((name) => new RegExp(`\\.${name}:(not\\(:)?empty`).test(selector)));
  expect(blind.map(({ selector }) => selector)).toEqual([]);
});
