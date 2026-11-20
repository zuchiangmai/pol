// @vitest-environment happy-dom
// The language is pinned as packages/ui/test/ui.test.tsx pins it, before the modules that read it are loaded.

import { expect, test, vi } from "vitest";
import { applyLanguages, domain } from "../../ui/src/words.ts";
import { ago as agoOf } from "../src/client/words.tsx";

// The words are the person's (@pol/ui/words); these read the source words, so the person reads Simplified Chinese.
vi.hoisted(() => {
  Object.defineProperty(globalThis.navigator, "languages", { value: ["zh-Hans"], configurable: true });
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const NOW = Date.UTC(2026, 10, 19, 8, 0, 0);
const ago = (at: number, now: number): string => agoOf(domain, at, now);

// A space where a digit meets Chinese (packages/ui i18n.js), as the comment on V0.2's fmt.ago writes it.
test("says how long ago in the person's words, as V0.2 said it", () => {
  expect(ago(NOW - 5_000, NOW)).toBe("刚刚");
  expect(ago(NOW - 5 * 60_000, NOW)).toBe("5 分钟前");
  expect(ago(NOW - 3 * 3_600_000, NOW)).toBe("3 小时前");
  expect(ago(NOW - 1 * 86_400_000, NOW)).toBe("昨天");
  expect(ago(NOW - 14 * 86_400_000, NOW)).toBe("14 天前");
  expect(ago(NOW - 90 * 86_400_000, NOW)).toBe("3 个月前");
});

test("an app that came with pol has no time, so no words rather than a count from 1970", () => {
  expect(ago(0, NOW)).toBe("");
});

test("a time ahead of this device's clock reads as just now", () => {
  expect(ago(NOW + 60_000, NOW)).toBe("刚刚");
});

test("a person reading English reads it in English, with no reload", async () => {
  await applyLanguages(["en"]);
  try {
    expect(ago(NOW - 5_000, NOW)).toBe("Just now");
    expect(ago(NOW - 3 * 3_600_000, NOW)).toBe("3 hours ago");
    expect(ago(NOW - 2 * 86_400_000, NOW)).toBe("2 days ago");
    expect(ago(0, NOW)).toBe("");
  } finally {
    await applyLanguages(["zh-Hans"]);
  }
});
