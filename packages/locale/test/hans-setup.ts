import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll } from "vitest";
import type { ResolvedDict } from "../src/locale/i18n.ts";

const CACHE_KEY = Symbol.for("pol.test.hansResolvedDict");
const HANS_DIR = join(import.meta.dirname, "../src/locale/l10n/hans");

beforeAll(async () => {
  const { resolve, use } = await import("../src/locale/i18n.ts");
  let dict = Reflect.get(process, CACHE_KEY) as ResolvedDict | undefined;
  if (!dict) {
    const layers = readdirSync(HANS_DIR)
      .filter((name) => name.endsWith(".json"))
      .sort()
      .map((name) => ({
        domain: name.slice(0, -".json".length),
        locale: "zh-Hans",
        tier: 4,
        entries: JSON.parse(readFileSync(join(HANS_DIR, name), "utf8")) as Record<string, string>,
        safe: true,
        builtin: true,
        at: 0,
      }));
    dict = resolve(["zh-Hans"], layers);
    Reflect.set(process, CACHE_KEY, dict);
  }
  use(new Map(dict), { save: false });
});
