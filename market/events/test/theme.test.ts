import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const DIR = join(import.meta.dirname, "../src/client");
const CSS = readFileSync(join(DIR, "events.css"), "utf8");
const SCOPES = [".ev-app", ".ev-page", ".ev-sheet"] as const;
const ALIAS: Readonly<Record<string, string>> = {
  "--ev-bg": "--ui-bg",
  "--ev-raised": "--ui-raised",
  "--ev-ink": "--ui-ink",
  "--ev-muted": "--ui-muted",
  "--ev-line": "--ui-line",
  "--ev-soft": "--ui-soft",
  "--ev-soft-ink": "--ui-soft-ink",
  "--ev-accent": "--ui-accent",
  "--ev-on-accent": "--ui-on-accent",
  "--ev-hover": "--ui-hover",
};
const OWN = ["--ev-popover", "--ev-input"];
const WARM = [...Object.keys(ALIAS), ...OWN];
const SHARED = [
  "--ui-bg",
  "--ui-ink",
  "--ui-accent",
  "--ui-line",
  "--ui-raised",
  "--ui-soft",
  "--ui-focus",
  "--bg",
  "--ink",
  "--accent",
  "--line",
  "--muted",
];
const STATUS = ["--ev-yellow", "--ev-yellow-bg", "--ev-orange", "--ev-faint"];

interface Rule {
  readonly at: readonly string[];
  readonly selector: string;
  readonly body: string;
}

function rules(css: string): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Rule[] = [];
  const walk = (from: number, at: readonly string[]): number => {
    let i = from;
    let head = "";
    while (i < text.length) {
      const c = text[i];
      if (c === "}") return i + 1;
      if (c === "{") {
        const name = head.trim();
        head = "";
        if (name.startsWith("@")) {
          i = walk(i + 1, [...at, name]);
          continue;
        }
        const end = text.indexOf("}", i);
        out.push({ at, selector: name, body: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
      head += c;
      i++;
    }
    return i;
  };
  walk(0, []);
  return out;
}

const declares = (r: Rule, name: string): boolean => new RegExp(`(^|[;\\s])${name}\\s*:`).test(r.body);
const scoped = (selector: string): boolean =>
  selector.split(/,(?![^(]*\))/).every((part) => SCOPES.some((scope) => part.includes(scope)) || /\.ev\b/.test(part));
const value = (r: Rule | undefined, name: string): string => r?.body.match(new RegExp(`${name}\\s*:\\s*([^;]+);`))?.[1]?.trim() ?? "";

const lightOf = (all: readonly Rule[], name: string): Rule | undefined =>
  all.find((r) => r.at.length === 0 && declares(r, name) && !r.selector.includes(":root"));
const chosenOf = (all: readonly Rule[], name: string): Rule | undefined =>
  all.find((r) => r.selector.startsWith(':root[data-theme="dark"]') && declares(r, name));
const systemOf = (all: readonly Rule[], name: string): Rule | undefined =>
  all.find((r) => r.at.some((a) => a.includes("prefers-color-scheme: dark")) && declares(r, name));

describe("the warm pilot stays inside 活动", () => {
  const all = rules(CSS);

  test("活动's warm colours are ui-kit's warm tone, named again on the module's root, its pages and its sheets", () => {
    const light = lightOf(all, "--ev-bg");
    expect(light?.selector.split(",").map((s) => s.trim())).toEqual([...SCOPES]);
    for (const [name, ui] of Object.entries(ALIAS)) expect(value(light, name), name).toBe(`var(${ui})`);
    for (const name of OWN) expect(declares(light as Rule, name), name).toBe(true);
  });

  test("only the colours the tone has no name for turn dark here, in both kinds of dark", () => {
    for (const dark of [chosenOf(all, "--ev-popover"), systemOf(all, "--ev-popover")]) {
      expect(dark, "a dark rule").toBeDefined();
      for (const scope of SCOPES) expect(dark?.selector).toContain(scope);
      for (const name of OWN) expect(declares(dark as Rule, name), name).toBe(true);
      for (const name of Object.keys(ALIAS)) expect(declares(dark as Rule, name), name).toBe(false);
    }
    expect(systemOf(all, "--ev-popover")?.selector).toContain(':root:not([data-theme="light"])');
  });

  test("活动's styles leave the city's and the workshop's variables to the tone", () => {
    for (const r of all) for (const name of SHARED) expect(declares(r, name), `${r.selector} ${name}`).toBe(false);
    expect(all.find((r) => r.selector.trim() === ".ev-app" && /background\s*:\s*var\(--ev-bg\)/.test(r.body))).toBeDefined();
  });

  test("a status tag keeps its colours inside a sheet portaled out of the page, light and dark", () => {
    for (const name of STATUS) {
      for (const rule of [lightOf(all, name), chosenOf(all, name), systemOf(all, name)].filter(
        (r) => name !== "--ev-faint" || r === lightOf(all, name),
      ))
        expect(rule?.selector, name).toMatch(/\.ev-sheet\b/);
    }
  });

  test("nothing in 活动's styles sets a variable on the page's root or outside its own boxes", () => {
    for (const r of all) {
      if (!WARM.some((name) => declares(r, name))) continue;
      expect(scoped(r.selector), r.selector).toBe(true);
      for (const part of r.selector.split(/,(?![^(]*\))/))
        expect(part.trim(), r.selector).not.toMatch(/^:root(\[[^\]]*\]|:not\([^)]*\))*$/);
    }
  });

  test("no other style sheet of 活动 sets the warm variables", () => {
    const sheets = readdirSync(DIR, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".css") && f !== "events.css");
    for (const f of sheets) {
      const text = readFileSync(join(DIR, f), "utf8");
      for (const name of WARM) expect(text.includes(`${name}:`), `${f} ${name}`).toBe(false);
    }
  });
});
