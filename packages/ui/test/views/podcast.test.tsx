// @vitest-environment happy-dom
//
// 播客's view: V0.2's page for the person's own show, found among the views
// that came with pol, drawn from the api the app hands over, and its actions
// reaching that api. The shell around it is ui.test.tsx's; here the view is
// drawn with a small os of its own, so the view's types stay in this package.

import type { EpisodeInput, PodcastApi, PodcastEpisode, PodcastState, ShowInput } from "@pol/app-kit/views/podcast";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { ViewOs } from "../../src/os.ts";
import { VIEWS } from "../../src/views/index.ts";

// The words are V0.2's source words: the person here writes Simplified Chinese (see ui.test.tsx).
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let roots: Root[] = [];

afterEach(() => {
  for (const r of roots) act(() => r.unmount());
  roots = [];
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
};
const drawn = (box: HTMLElement, selector: string): Promise<void> => vi.waitFor(() => expect(box.querySelector(selector)).not.toBeNull(), { timeout: 5000 });

const EPISODE: PodcastEpisode = { guid: "e1", title: "第一夜", notes: "开场。", at: Date.UTC(2026, 10, 1, 12), dur: 751, pending: false };

/** A show as 播客 would hand it over, kept in memory; what it was asked to do is in `asked`. */
function app(withShow: boolean, extra: Partial<PodcastState> = {}) {
  const listeners = new Set<() => void>();
  const asked: string[] = [];
  let shown = withShow;
  const state = (): PodcastState => ({
    body: shown
      ? {
          kind: "podcast",
          files: {},
          show: { title: "夜谈", about: "睡前聊半小时。", author: "主播", lang: "zh-CN", category: "Society & Culture", explicit: false },
          episodes: [EPISODE],
        }
      : null,
    id: shown ? "cid-1" : "",
    eps: shown ? [EPISODE] : [],
    cover: "",
    coverType: "",
    feeds: false,
    feed: "",
    page: "",
    hosted: true,
    city: "测试城",
    sent: false,
    uploading: false,
    failed: "",
    online: true,
    defaults: { author: "", category: "Society & Culture", explicit: false },
    ...extra,
  });
  const api: PodcastApi = {
    me: "did:zu:me",
    LANGS: ["zh-CN", "en"],
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    state,
    async saveShow(form: ShowInput) {
      asked.push(`saveShow:${form.title}:${form.author}:${form.lang}`);
      shown = true;
      for (const listener of listeners) listener();
      return true;
    },
    async addEpisode(form: EpisodeInput) {
      asked.push(`addEpisode:${form.title}`);
      return true;
    },
    async editEpisode(guid) {
      asked.push(`editEpisode:${guid}`);
      return true;
    },
    async removeEpisode(guid) {
      asked.push(`removeEpisode:${guid}`);
      return true;
    },
    async unpublishShow() {
      asked.push("unpublishShow");
      return true;
    },
    retry: () => {},
    async keepFile(file) {
      asked.push(`keepFile:${file.mime}`);
      return { hash: file.hash, mime: file.mime, size: file.size, cid: "bafkreicover" };
    },
    feedUrl() {
      if (extra.feed) return extra.feed;
      throw new Error("no feed yet");
    },
  };
  return { api, asked };
}

/** The part of the shell's os this view asks of; a sheet is drawn into the body, as V0.2's was. */
function osFor(toasts: string[], files: string[] = []): ViewOs {
  const never = () => () => {};
  return {
    app: "podcast",
    manifest: { id: "podcast", name: "podcast", reads: [], frame: "own" },
    me: () => ({ id: "did:zu:me", name: "…zu:me" }),
    name: (did: string) => did,
    who: (did: string) => did,
    seat: () => null,
    title: () => "podcast",
    toast: (text: string) => void toasts.push(text),
    file: async (cid, type) => {
      files.push(`${cid} ${type}`);
      return { url: `blob:${cid}`, release: () => {} };
    },
    go: () => {},
    sheet(html, onMount) {
      const sheet = document.createElement("div");
      sheet.className = "sheet";
      sheet.innerHTML = html;
      document.body.append(sheet);
      let after: unknown;
      const close = (): void => {
        sheet.remove();
        if (typeof after === "function") after();
      };
      for (const button of sheet.querySelectorAll<HTMLElement>("[data-close]")) button.onclick = close;
      after = onMount?.(sheet, close);
      return close;
    },
    onBatch: never,
    versionOf: () => 0,
    city: { on: never } as unknown as ViewOs["city"],
    circle: { on: never },
  };
}

const open = async (api: PodcastApi, toasts: string[] = [], files: string[] = []): Promise<HTMLElement> => {
  const entry = VIEWS.get("podcast");
  if (!entry) throw new Error("no view is named podcast");
  const View = await entry.load();
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  await act(async () => root.render(createElement(View, { os: osFor(toasts, files), api: api as never, sub: "", renderSlot: () => null })));
  return box;
};

const type = (input: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

test("the person's show is drawn as V0.2 drew it: the card, its state, and the episodes", async () => {
  const { api } = app(true);
  const toasts: string[] = [];
  const box = await open(api, toasts);
  await drawn(box, ".pc-show");
  expect(box.querySelector(".pc-top h1")?.textContent).toBe("podcast");
  expect(box.querySelector(".pc-show h2")?.textContent).toBe("夜谈");
  expect(box.querySelector(".pc-show .meta")?.textContent).toBe("主播");
  // Not yet kept by the city: 待上传.
  expect(box.querySelector(".pc-row .pc-chip")?.textContent).toBe("待上传");
  expect([...box.querySelectorAll(".pc-ep b")].map((b) => b.textContent)).toEqual(["第一夜"]);
  expect(box.querySelector(".pc-ep .meta")?.textContent).toContain("12:31");
  expect(box.querySelector(".pc-note")).toBeNull();
  // The city runs no feed service: one line says so, with no address, no copy and no link to a page.
  expect(box.querySelector(".pc-feed")?.textContent).toBe("本城未开启播客订阅");
  expect(box.querySelector(".pc-feed code")).toBeNull();
  expect(box.querySelector(".pc-feed button")).toBeNull();
  expect([...box.querySelectorAll(".pc-row a")].map((a) => a.textContent)).not.toContain("打开节目页");
  expect(toasts).toEqual([]);
});

test("with the city's feed service, the address is written out in full and copied as it is; until it is said, there is nothing to copy", async () => {
  const waiting = app(true, { feeds: true });
  const before = await open(waiting.api);
  await drawn(before, ".pc-feed code");
  expect(before.querySelector(".pc-feed code")?.textContent).toBe("…");
  expect(before.querySelector(".pc-feed button")).toBeNull();

  // A host that does not know its public origin gives the path: the page writes it out on its own origin.
  const { api } = app(true, { feeds: true, feed: "/.well-known/pol-feed/did:zu:me~podcast.xml" });
  const toasts: string[] = [];
  const box = await open(api, toasts);
  await drawn(box, ".pc-feed button");
  const full = `${location.origin}/.well-known/pol-feed/did:zu:me~podcast.xml`;
  expect(box.querySelector(".pc-feed code")?.textContent).toBe(full);
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
  (box.querySelector(".pc-feed button") as HTMLElement).click();
  await vi.waitFor(() => expect(toasts).toEqual(["已复制"]));
  expect(copied).toEqual([full]);
});

test("with no show, the form makes one through the app's api, the person's language filled in", async () => {
  const { api, asked } = app(false);
  const box = await open(api);
  await drawn(box, ".pc-form");
  expect(box.querySelector(".pc-form button[type=submit]")?.textContent).toBe("新建节目");
  const [title, author] = [...box.querySelectorAll<HTMLInputElement>(".pc-form input.field")];
  if (!title || !author) throw new Error("the form has no fields");
  type(title, "夜谈");
  type(author, "主播");
  type(box.querySelector("textarea") as HTMLTextAreaElement, "睡前聊半小时。");
  await settle();
  (box.querySelector(".pc-form button[type=submit]") as HTMLElement).click();
  await vi.waitFor(() => expect(asked).toEqual(["saveShow:夜谈:主播:zh-CN"]));
  await drawn(box, ".pc-show");
});

test("removing an episode asks once more on a sheet, then reaches the api", async () => {
  const { api, asked } = app(true);
  const box = await open(api);
  await drawn(box, ".pc-ep");
  (box.querySelector(".pc-ep button.link") as HTMLElement).click();
  await drawn(box, ".pc-ep-form");
  (box.querySelector(".pc-ep-form .danger") as HTMLElement).click();
  await vi.waitFor(() => expect(document.querySelector("[data-yes]")).not.toBeNull());
  expect(document.body.textContent).toContain("移除「第一夜」？");
  (document.querySelector("[data-yes]") as HTMLElement).click();
  await vi.waitFor(() => expect(asked).toEqual(["removeEpisode:e1"]));
});

test("the cover is drawn from this device by its CID, and the feed's address is the one the city's feed service gave", async () => {
  const feed = "https://city.example/.well-known/pol-feed/did:zu:me~podcast.xml";
  const { api } = app(true, { cover: "bafkreicover", coverType: "image/jpeg", feeds: true, feed, sent: true });
  const files: string[] = [];
  const box = await open(api, [], files);
  await drawn(box, ".pc-show img.pc-cover");
  expect(files).toContain("bafkreicover image/jpeg");
  expect(box.querySelector(".pc-show img.pc-cover")?.getAttribute("src")).toBe("blob:bafkreicover");
  expect(box.querySelector(".pc-feed code")?.textContent).toBe(feed);
  // Everything is with the city: no chip.
  expect(box.querySelector(".pc-row .pc-chip")).toBeNull();
});
