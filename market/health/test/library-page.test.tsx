// @vitest-environment happy-dom

import { domain } from "@pol/locale/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { LibSub } from "../src/client/lib/health/db/lib-sub.ts";
import type { LibPack } from "../src/client/lib/health/db/library.ts";
import { ChatLibraryAsk, LibraryPage } from "../src/client/library/library-page.tsx";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => document.body.replaceChildren());

const h = domain("health");
const H = (c: string) => c.repeat(64);
const topic = (id: string) => ({ id, title: `${id} title`, chapter: null, metrics: [], bytes: 2048 });
const pack = (id: string, lang: "en" | "zh-Hans", topics: string[]) => ({
  id,
  kind: "public",
  access: "public",
  status: "active",
  title: "Common conditions",
  publisher: { name: "Team", role: "team" },
  reviewed: false,
  lang,
  license: "CC-BY-4.0",
  version: 3,
  manifest: { sha256: H("a"), bytes: 10 },
  bundle: { sha256: H("b"), bytes: 300_000 },
  topics: topics.map(topic),
});
const CATALOG = JSON.stringify({
  format: 1,
  loinc: { version: "2.83", terms: {} },
  topicNames: {},
  chapters: [],
  packs: [pack("public.zh-hans", "zh-Hans", ["gout", "asthma"]), pack("public.en", "en", ["gout", "asthma", "misc"])],
});
const held = (id: string): LibPack => ({
  id,
  kind: "public",
  version: 3,
  state: "active",
  missing: null,
  manifest: "",
  updated: 5,
  docs: 2,
  bytes: 9,
});

function rig(subs: LibSub[] = [], packs: LibPack[] = [], o: { failed?: string[]; refuse?: boolean; arrives?: boolean } = {}) {
  const set: LibSub[] = [];
  const flags: unknown[] = [];
  let syncs = 0;
  const rpc = {
    libCatalog: async () => ({ body: CATALOG, fetched: Date.now() }),
    libPacks: async () => packs,
    libSubs: async () => [...subs, ...set],
    libFlags: async () => ({ asked: false, autoOff: [] }),
    libSubSet: async (a: LibSub) => {
      if (o.refuse) throw new Error("full");
      set.push(a);
    },
    libSetFlag: async (a: unknown) => void flags.push(a),
    libList: async () => [],
    libWasReset: async () => false,
  };
  const toasts: string[] = [];
  const deps = {
    db: { rpc },
    library: {
      sync: async () => {
        syncs++;
        if (o.arrives) for (const s of set) packs.push(held(s.pack));
        return { fetched: true, failed: [] };
      },
      last: () => ({ failed: (o.failed ?? []).map((id) => ({ id })) }),
    },
    now: () => Date.now(),
    devicePrefix: "https://b.test/",
    libLink: { take: () => null, put: () => {} },
    copy: async () => true,
    shell: { toast: (x: string) => void toasts.push(x), go: () => {} },
  } as unknown as Parameters<typeof LibraryPage>[0]["deps"];
  return { deps, set, flags, toasts, syncs: () => syncs };
}

const mount = async (node: React.ReactNode) => {
  const box = document.createElement("div");
  document.body.append(box);
  await act(async () => createRoot(box).render(node));
  for (let i = 0; i < 5; i++) await act(async () => new Promise((r) => setTimeout(r, 10)));
  return box;
};
const press = async (box: Element, text: string) => {
  const b = [...box.querySelectorAll("button")].find((x) => x.textContent === text);
  if (!b) throw new Error(`no button ${text}`);
  await act(async () => b.click());
  for (let i = 0; i < 5; i++) await act(async () => new Promise((r) => setTimeout(r, 10)));
};

test("a library is one card for every language, and Download takes all of it, with no language or disease to choose", async () => {
  const r = rig();
  const box = await mount(<LibraryPage deps={r.deps} db={true} first={false} back={() => {}} />);
  expect(box.querySelectorAll(".h-lib-card")).toHaveLength(1);
  expect(box.querySelector('input[type="checkbox"]')).toBeNull();
  expect([...box.querySelectorAll("button")].map((b) => b.textContent)).not.toContain(h("Choose diseases"));
  await press(box, h("Download"));
  expect(r.set).toEqual([
    { pack: "public.zh-hans", picked: "all" },
    { pack: "public.en", picked: "all" },
  ]);
  expect(r.flags).toContainEqual({ asked: true });
});

test("Download says Downloaded only when every language arrived, and says it failed otherwise", async () => {
  const good = rig([], [], { arrives: true });
  const box = await mount(<LibraryPage deps={good.deps} db={true} first={false} back={() => {}} />);
  await press(box, h("Download"));
  expect(box.textContent).toContain(h("Downloaded “{name}”", { name: "Common conditions" }));
  expect(good.toasts).toEqual([]);
  const bad = rig([], [], { failed: ["public.en"] });
  const other = await mount(<LibraryPage deps={bad.deps} db={true} first={false} back={() => {}} />);
  await press(other, h("Download"));
  expect(other.textContent).not.toContain(h("Downloaded “{name}”", { name: "Common conditions" }));
  expect(other.querySelector(".h-lib-state")?.textContent).toBe(h("Download failed"));
  expect(bad.toasts).toEqual([h("Download failed")]);
});

test("the chat's ask says when the download it started failed", async () => {
  const r = rig([], [], { failed: ["public.en"] });
  const box = await mount(<ChatLibraryAsk deps={r.deps} />);
  await press(box, h("Download"));
  expect(r.toasts).toEqual([h("Downloading the library. The Health Assistant uses it once it's ready."), h("Download failed")]);
});

test("a library only partly on this device says so and offers to download all of it", async () => {
  const r = rig([{ pack: "public.zh-hans", picked: ["gout"] }], [held("public.zh-hans")]);
  const box = await mount(<LibraryPage deps={r.deps} db={true} first={false} back={() => {}} />);
  expect(box.querySelector(".h-lib-state")?.textContent).toBe(h("Incomplete"));
  await press(box, h("Download all"));
  expect(r.set).toEqual([
    { pack: "public.zh-hans", picked: "all" },
    { pack: "public.en", picked: "all" },
  ]);
});

test("the detail page lists every disease of every language once, read-only, and removing takes every language away", async () => {
  const all = [
    { pack: "public.zh-hans", picked: "all" as const },
    { pack: "public.en", picked: "all" as const },
  ];
  const r = rig(all, [held("public.zh-hans"), held("public.en")]);
  const box = await mount(<LibraryPage deps={r.deps} db={true} first={false} back={() => {}} />);
  expect(box.querySelector(".h-lib-state")?.textContent).toBe(h("Downloaded"));
  await act(async () => (box.querySelector(".h-lib-row") as HTMLButtonElement).click());
  expect([...box.querySelectorAll(".h-libp .h-lib-chip")].map((x) => x.textContent)).toEqual(["gout title", "asthma title", "misc title"]);
  expect(box.querySelector('.h-libp input[type="checkbox"]')).toBeNull();
  await press(box, h("Remove library"));
  expect(r.set).toEqual([
    { pack: "public.zh-hans", picked: null },
    { pack: "public.en", picked: null },
  ]);
});

test("a library that failed to download says so and tries again from the list", async () => {
  const r = rig([{ pack: "public.zh-hans", picked: "all" }], [], { failed: ["public.zh-hans"] });
  const box = await mount(<LibraryPage deps={r.deps} db={true} first={false} back={() => {}} />);
  expect(box.querySelector(".h-lib-state")?.textContent).toBe(h("Download failed"));
  const before = r.syncs();
  await press(box, h("Try again"));
  expect(r.syncs()).toBe(before + 1);
});

test("the chat's ask goes away for Not now and is not asked again, and says so when a download can't be saved", async () => {
  const later = rig();
  const box = await mount(<ChatLibraryAsk deps={later.deps} />);
  await press(box, h("Not now"));
  expect(box.querySelector(".h-lib-ask")).toBeNull();
  expect(later.flags).toEqual([{ asked: true }]);
  expect(later.set).toEqual([]);
  const full = rig([], [], { refuse: true });
  const again = await mount(<ChatLibraryAsk deps={full.deps} />);
  await press(again, h("Download"));
  expect(full.toasts).toEqual([h("Couldn't save it on this device.")]);
  expect(again.querySelector(".h-lib-ask")).not.toBeNull();
});

test("the chat's ask downloads every language at once", async () => {
  const r = rig();
  const box = await mount(<ChatLibraryAsk deps={r.deps} />);
  expect(box.querySelector('input[type="checkbox"]')).toBeNull();
  expect([...box.querySelectorAll("button")].map((b) => b.textContent)).toEqual([h("Download"), h("Not now")]);
  await press(box, h("Download"));
  expect(r.set.map((x) => x.pack)).toEqual(["public.zh-hans", "public.en"]);
  expect(r.syncs()).toBe(1);
  expect(box.querySelector(".h-lib-ask")).toBeNull();
});
