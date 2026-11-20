// @vitest-environment happy-dom
//
// What an app's methods throw, said in the person's language (src/said): the
// api an app hands its view is handed on with its methods wrapped, and an
// error's sentence is looked up in the app's own domain, then V0.2's "os",
// V0.2's server replies, then pol's own. Through the shell, a view's toast says
// the app's refusal in English for a person who reads English.
//
// The language is pinned before the modules that read it are loaded: English first.

import { join } from "node:path";
import { malformed, NOT_YET, notYet, refusal } from "@pol/app-kit";
import type { BoardNotice, BulletinBoard } from "@pol/app-kit/views/bulletin";
import { guarded } from "@pol/boot/sandbox";
import { sentenceOf, ViewService } from "@pol/device";
import { Context } from "cordis";
import { beforeAll, expect, test, vi } from "vitest";
import { shellWords } from "../../../scripts/shell-words.ts";
import { type Place, UiService } from "../src/index.ts";
import * as locale from "../src/locale.ts";
import * as renderer from "../src/renderer.ts";
import { sayError, withSaid } from "../src/said/index.ts";
import { bootL10n } from "../src/v02/l10n/load.js";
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
      score: async () => {
        calls.push("score");
        throw new Error("仅评委可评分");
      },
      addPlace: async () => {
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
  const seen = withSaid(api, "hack");
  expect((await failed(seen.score())).message).toBe("Only judges can score");
  expect(calls).toEqual(["score"]);
  // A sentence with values is looked up as written, and filled in the person's language.
  expect((await failed(withSaid(api, "curate").addPlace())).message).toBe("At most 30 usual places");
  expect((await failed(withSaid(api, "embassy").setKey())).message).toBe("Only coordinators can set up keys");
  // V0.2's server words (said.js) for what the archive's AI step says as V0.2's server did.
  expect((await failed(withSaid(api, "archive").tidy())).message).toBe("Couldn’t parse the request");

  await applyLanguages(["zh-Hant"]);
  expect((await failed(seen.score())).message).toBe("僅評委可評分");
  await applyLanguages(["zh-Hans"]);
  expect((await failed(seen.score())).message).toBe("仅评委可评分");
  expect((await failed(withSaid(api, "archive").tidy())).message).toBe("无法解析请求");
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
  const seen = withSaid(api, "hack");
  expect(seen.me).toBe("did:zu:me");
  expect(await seen.ok()).toBe(7);
  expect(seen.watch).toBe(seen.watch);
  const told: string[] = [];
  seen.watch(() => told.push("changed"));
  expect(told).toEqual(["changed"]);
  // Taken off the api, a method still works on its app.
  const { score } = seen;
  expect((await failed(score())).message).toBe("Only judges can score");
});

test("pol's own sentences an error may carry are written out for their translations: the kernel's and app-kit's", () => {
  const ours = new Set(shellWords(root, ["packages/ui/src/said"]).map((s) => s.src));
  const kernel = ["offline", "timeout", "busy", "stale", "full", "big", "auth", "bad", "deny", "none", "broken"].map(sentenceOf);
  expect([...kernel, NOT_YET, "内容格式不正确"].filter((s) => !ours.has(s))).toEqual([]);
});

// ---- through the shell ----

function board(): BulletinBoard {
  const notices: BoardNotice[] = [
    { id: "a~1", by: "did:zu:abcdefghijklmnop", at: Date.UTC(2026, 10, 18, 4), body: { text: "周五停水" }, pending: false },
  ];
  return {
    me: "did:zu:me",
    city: () => ({ id: "did:zu:city", name: "测试城" }),
    can: () => true,
    programs: () => [],
    load: () => {},
    count: () => 12,
    notices: () => notices,
    today: () => ({ from: 0, to: 1, events: [], joined: 1, posted: 1 }),
    watch: () => () => {},
    post: async () => true,
    takeDown: async () => {
      throw new Error("仅协调者可张贴告示");
    },
  };
}

test("a view shows what the app threw in the person's language: 布告栏's refusal, in English", async () => {
  const ctx = new Context();
  await ctx.plugin(ViewService);
  await ctx.plugin(renderer);
  await ctx.plugin(locale);
  await ctx.plugin(UiService);
  try {
    await ctx.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("bulletin", board()) }, "bulletin"));
    const place: Place = { path: "", go: () => {}, to: () => {}, home: () => {} };
    const box = ctx.ui.surface("bulletin", place) as HTMLElement;
    document.body.append(box);
    await vi.waitFor(() => expect(box.querySelector(".bb-off")).not.toBeNull(), { timeout: 5000 });
    (box.querySelector(".bb-off") as HTMLElement).click();
    await vi.waitFor(() => expect(box.querySelector("[data-yes]")).not.toBeNull());
    (box.querySelector("[data-yes]") as HTMLElement).click();
    await vi.waitFor(() => expect(box.querySelector("#toast")?.textContent).toBe("Only coordinators can post notices"));
  } finally {
    await ctx.fiber.dispose();
    document.body.replaceChildren();
  }
});
