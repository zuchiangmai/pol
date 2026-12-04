import { beforeAll } from "vitest";
import HANS from "../src/locale/l10n/packs/zh-Hans.json" with { type: "json" };

beforeAll(async () => {
  const { resolve, use } = await import("../src/locale/i18n.ts");
  const layers = Object.entries(HANS as Record<string, Record<string, string>>).map(([domain, entries]) => ({
    domain,
    locale: "zh-Hans",
    tier: 4,
    entries,
    safe: true,
    builtin: true,
    at: 0,
  }));
  use(resolve(["zh-Hans"], layers), { save: false });
});
