import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll } from "vitest";
import type { ResolvedDict } from "../src/locale/i18n.ts";

const CACHE_KEY = Symbol.for("pol.test.hansResolvedDict");
const HANS_PATH = join(import.meta.dirname, "../src/locale/l10n/packs/zh-Hans.json");

beforeAll(async () => {
  const { resolve, use } = await import("../src/locale/i18n.ts");
  let dict = Reflect.get(process, CACHE_KEY) as ResolvedDict | undefined;
  if (!dict) {
    const hans = JSON.parse(readFileSync(HANS_PATH, "utf8")) as Record<string, Record<string, string>>;
    const layers = Object.entries(hans).map(([domain, entries]) => ({
      domain,
      locale: "zh-Hans",
      tier: 4,
      entries,
      safe: true,
      builtin: true,
      at: 0,
    }));
    dict = resolve(["zh-Hans"], layers);
    Reflect.set(process, CACHE_KEY, dict);
  }
  use(new Map(dict), { save: false });
});
