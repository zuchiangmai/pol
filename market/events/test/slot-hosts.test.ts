import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const CSS = readFileSync(join(import.meta.dirname, "../src/client/events.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

const DRAWN = ":not([data-slot-error]):is(:not(:empty), img, svg, video, audio, canvas, iframe, input, select, textarea, button)";

const EMPTY_ANCHOR = [`:not(:has(> :not([data-slot]), > [data-slot] > ${DRAWN}))`];

const HIDES_EMPTY_PLACE_HOSTS: Readonly<Record<string, string>> = {
  "ev-banner": ".ev-banner",
  "ev-strip": ".ev-strip",
  "ev-duties": ".ev-duties",
  "ev-promote-slot": ".ev-promote-slot",
  "ev-new-slot": ".ev-new-slot",
  "ev-recap": ".ev-after > ",
  "ev-roster-x": ".ev-roster-x",
  "ev-recent-x": ".ev-recent-x",
  "ev-cap-tools": ".ev-cap-tools",
};

const HOSTS = [...Object.keys(HIDES_EMPTY_PLACE_HOSTS), "ev-more-slot", "ev-more-tools"];

function topLevel(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) {
      out.push(list.slice(from, i));
      from = i + 1;
    }
  }
  return [...out, list.slice(from)];
}

const rules = (): { selector: string; body: string }[] =>
  [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((m) =>
    topLevel(m[1] ?? "").map((selector) => ({ selector: selector.trim(), body: m[2] ?? "" })),
  );

test("a box around another app's place is taken away when the place holds only dsh's empty anchor", () => {
  const missing = Object.entries(HIDES_EMPTY_PLACE_HOSTS).filter(
    ([, head]) =>
      !rules().some(
        ({ selector, body }) =>
          /display:\s*none/.test(body) && selector.startsWith(head) && EMPTY_ANCHOR.some((form) => selector.endsWith(form)),
      ),
  );
  expect(missing.map(([name]) => name)).toEqual([]);
});

test("a box shows for another app's place only when the place drew something more than an error or an empty wrapper", () => {
  const loose = rules().filter(
    ({ selector }) =>
      HOSTS.some((name) => selector.includes(`.${name}`)) &&
      selector.includes("[data-slot] >") &&
      !selector.includes(`[data-slot] > ${DRAWN}`),
  );
  expect(loose.map(({ selector }) => selector)).toEqual([]);
});

test("no rule for such a box asks :empty, which dsh's anchor never is", () => {
  const blind = rules().filter(({ selector }) => HOSTS.some((name) => new RegExp(`\\.${name}:(not\\(:)?empty`).test(selector)));
  expect(blind.map(({ selector }) => selector)).toEqual([]);
});
