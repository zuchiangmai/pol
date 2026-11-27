// @vitest-environment happy-dom
//
// What an app's methods throw, said in the person's language (src/said): the
// api an app hands its view is handed on with its methods wrapped, and an
// error's sentence is looked up in the app's own domain, then V0.2's "os",
// V0.2's server replies, then pol's own. (Through the page, 布告栏's refusal said
// in English: market/bulletin/test/client.test.tsx.)
//
// The language is pinned before the modules that read it are loaded: English first.

import { join } from "node:path";
import { malformed, NOT_YET, notYet, refusal } from "@pol/app-kit";
import { sentenceOf } from "@pol/device";
import { beforeAll, expect, test, vi } from "vitest";
import { shellWords } from "../../../scripts/shell-words.ts";
import { bootL10n } from "../src/locale/l10n/load.ts";
import { sayError, withSaid } from "../src/said/index.ts";
import { applyLanguages } from "../src/words.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

beforeAll(async () => {
  await bootL10n();
});

// happy-dom has its own URL: the repository is found from this file's folder instead.
const root = join(import.meta.dirname, "../../..");

/** An app's api as a compartment hands it over: plain methods, a getter, sync and async throws. */
function desk() {
  const calls: string[] = [];
  return {
    calls,
    api: {
      get me() {
        return "did:zu:me";
      },
      addPlace: async () => {
        calls.push("addPlace");
        throw refusal("常用地点最多 {n} 个", { n: 30 });
      },
      setKey: async () => {
        throw new Error("仅协调者可配置密钥");
      },
      tidy: async () => {
        throw new Error("看不懂这个请求");
      },
      found: async () => {
        throw notYet("a way to found a city from a device is not carried yet");
      },
      feedUrl: (): string => {
        throw notYet("the city's host does not serve podcast feeds");
      },
      offline: async () => {
        throw Object.assign(new Error(sentenceOf("offline")), { word: "offline", stale: true });
      },
      theirs: async () => {
        throw new Error("Social Layer said no");
      },
      ok: async () => 7,
      watch: (fn: () => void) => {
        fn();
        return () => {};
      },
    },
  };
}

const failed = async (p: Promise<unknown>): Promise<Error & Record<string, unknown>> => {
  try {
    await p;
  } catch (err) {
    return err as Error & Record<string, unknown>;
  }
  throw new Error("it did not fail");
};

test("an app's sentence is said in the person's language, from its own domain, V0.2's os, or V0.2's server replies", async () => {
  const { api, calls } = desk();
  // A sentence with values is looked up as written, and filled in the person's language.
  const seen = withSaid(api, "curate");
  expect((await failed(seen.addPlace())).message).toBe("You can add up to 30 usual places.");
  expect(calls).toEqual(["addPlace"]);
  expect((await failed(withSaid(api, "embassy").setKey())).message).toBe("Only coordinators can set up keys.");
  // V0.2's server words (said.js) for what the archive's AI step says as V0.2's server did.
  expect((await failed(withSaid(api, "Archive").tidy())).message).toBe("Couldn’t read the request.");

  await applyLanguages(["zh-Hant"]);
  expect((await failed(seen.addPlace())).message).toBe("常用地點最多 30 個");
  await applyLanguages(["zh-Hans"]);
  expect((await failed(seen.addPlace())).message).toBe("常用地点最多 30 个");
  expect((await failed(withSaid(api, "Archive").tidy())).message).toBe("无法解析请求");
  await applyLanguages(["en"]);
});

test("what is not done yet is said as pol's sentence; what the error carries stays; another party's words stay", async () => {
  await applyLanguages(["zh-Hans"]);
  const { api } = desk();
  const seen = withSaid(api, "embassy");
  const err = await failed(seen.found());
  expect(err.message).toBe(NOT_YET);
  expect(err.words).toEqual({ s: NOT_YET });
  // A method that throws at once is said the same way.
  expect(() => seen.feedUrl()).toThrow(NOT_YET);
  // The same error, with what else it carries: a view looks at `word` and `stale`.
  const away = await failed(seen.offline());
  expect(away).toBeInstanceOf(Error);
  expect(away).toMatchObject({ word: "offline", stale: true, message: "没有联网。" });
  expect((await failed(seen.theirs())).message).toBe("Social Layer said no");
  expect((sayError("app", malformed("not a ev/event body")) as Error).message).toBe("内容格式不正确");
  expect(sayError("app", "a string")).toBe("a string");
  await applyLanguages(["en"]);
});

test("the api is the app's: fields read through, results come back, a method read twice is the same function", async () => {
  const { api } = desk();
  const seen = withSaid(api, "curate");
  expect(seen.me).toBe("did:zu:me");
  expect(await seen.ok()).toBe(7);
  expect(seen.watch).toBe(seen.watch);
  const told: string[] = [];
  seen.watch(() => told.push("changed"));
  expect(told).toEqual(["changed"]);
  // Taken off the api, a method still works on its app.
  const { addPlace } = seen;
  expect((await failed(addPlace())).message).toBe("You can add up to 30 usual places.");
});

test("pol's own sentences an error may carry are written out for their translations: the kernel's and app-kit's", () => {
  const ours = new Set(shellWords(root, ["packages/locale/src/said"]).map((s) => s.src));
  const kernel = ["offline", "timeout", "busy", "stale", "full", "big", "auth", "bad", "deny", "none", "broken"].map(sentenceOf);
  expect([...kernel, NOT_YET, "内容格式不正确"].filter((s) => !ours.has(s))).toEqual([]);
});

// ---- through the shell ----
