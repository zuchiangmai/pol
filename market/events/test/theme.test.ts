import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const DIR = join(import.meta.dirname, "../src/client");
const CSS = readFileSync(join(DIR, "events.css"), "utf8");
const SCOPES = [".ev-app", ".ev-page", ".ev-sheet"] as const;
const WARM = [
  "--ev-bg",
  "--ev-raised",
  "--ev-popover",
  "--ev-ink",
  "--ev-muted",
  "--ev-line",
  "--ev-soft",
  "--ev-soft-ink",
  "--ev-accent",
  "--ev-on-accent",
  "--ev-input",
];
const SHARED = ["--ui-bg", "--ui-ink", "--ui-accent", "--ui-line", "--bg", "--ink", "--accent", "--line", "--muted"];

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

describe("the warm pilot stays inside 活动", () => {
  const all = rules(CSS);

  test("every warm variable is set on the module's root, its pages and its sheets, in light and in both kinds of dark", () => {
    const light = all.find((r) => r.at.length === 0 && declares(r, "--ev-bg") && !r.selector.includes(":root"));
    expect(light?.selector.split(",").map((s) => s.trim())).toEqual([...SCOPES]);
    for (const name of WARM) expect(declares(light as Rule, name), name).toBe(true);
    expect(value(light, "--ev-accent")).toBe("oklch(0.565 0.1375 39.0427)");
    const chosen = all.find((r) => r.selector.startsWith(':root[data-theme="dark"]') && declares(r, "--ev-bg"));
    const system = all.find((r) => r.at.some((a) => a.includes("prefers-color-scheme: dark")) && declares(r, "--ev-bg"));
    for (const dark of [chosen, system]) {
      expect(dark, "a dark rule").toBeDefined();
      for (const scope of SCOPES) expect(dark?.selector).toContain(scope);
      expect(value(dark, "--ev-bg")).toBe("oklch(0.2679 0.0036 106.6427)");
      expect(value(dark, "--ev-accent")).toBe("oklch(0.6724 0.1308 38.7559)");
    }
    expect(system?.selector).toContain(':root:not([data-theme="light"])');
  });

  test("the city's and the workshop's variables are pointed at the warm ones inside the scope only", () => {
    const light = all.find((r) => r.at.length === 0 && declares(r, "--ev-bg") && !r.selector.includes(":root"));
    for (const name of SHARED) expect(value(light, name), name).toMatch(/^var\(--ev-/);
    expect(all.find((r) => r.selector.trim() === ".ev-app" && /background\s*:\s*var\(--ev-bg\)/.test(r.body))).toBeDefined();
  });

  test("nothing in 活动's styles sets a variable on the page's root or outside its own boxes", () => {
    for (const r of all) {
      const sets = [...WARM, ...SHARED, "--ui-raised", "--ui-soft", "--ui-focus"].some((name) => declares(r, name));
      if (!sets) continue;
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
