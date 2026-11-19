// @vitest-environment happy-dom
//
// 档案馆's view: V0.2's archive, loaded as the shell loads it (the folder's
// index.ts), drawn with an `os` like the shell's and an api shaped as the app
// hands it over (kept in memory here): the shelf with its rows, an item
// opened, a note added through the add sheet reaching the api; the event's
// time in its own zone; sections with no row of chips repeating them.

import type { ArcBlock, ArcChan, ArcConn, ArcEvent, ArchiveApi, ArcNewItem, ArcWorld } from "@pol/app-kit/views/archive";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { OsCity, ViewOs } from "../../src/os.ts";
import { views } from "../../src/views/archive/index.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const CITY = "did:zu:city";
const ME = "did:zu:abcdefghijklmnop";
const EVENT = "e".repeat(64);
const TOPIC = "a".repeat(64);
const NOTE = "b".repeat(64);
const LINK = "c".repeat(64);
const PHOTO = "f".repeat(64);
const PHOTO_CID = "bafkreiphoto";
const AT = Date.UTC(2026, 10, 18, 4);

let root: Root | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

const drawn = (box: HTMLElement, selector: string): Promise<void> => vi.waitFor(() => expect(box.querySelector(selector)).not.toBeNull(), { timeout: 5000 });

/** An archive as 档案馆 would hand it over: one event with a note and a link, one topic of the person's own. */
function archive() {
  const listeners = new Set<() => void>();
  const added: { chan: string; item: ArcNewItem; priv: boolean }[] = [];
  const conn = (chan: string, block: string): ArcConn => ({ chan, block, by: ME, at: AT, own: true });
  const block = (id: string, kind: "text" | "link" | "image", title: string, body: string, url = ""): ArcBlock => ({
    id,
    ref: `${ME}~${id.slice(0, 4)}`,
    by: ME,
    at: AT,
    kind,
    title,
    body,
    url,
    pic: kind === "image" ? PHOTO_CID : "",
    picType: kind === "image" ? "image/jpeg" : "",
    desc: "",
    site: "",
    w: 0,
    h: 0,
    ups: 0,
    done: false,
    take: "",
    dur: 0,
    from: [],
    in: [conn(EVENT, id)],
    state: "open",
    private: false,
    sharer: { by: ME },
    pending: id === NOTE,
  });
  const ev: ArcEvent = {
    id: EVENT,
    ref: `${ME}~e1`,
    host: ME,
    at: AT,
    title: "开幕夜",
    about: "",
    start: AT,
    end: AT + 3_600_000,
    tz: "UTC",
    place: "广场",
    review: "ok",
    state: "",
    polis: CITY,
    going: new Set(),
    here: new Set(),
  };
  const chans = new Map<string, ArcChan>([
    [
      EVENT,
      {
        id: EVENT,
        ref: ev.ref,
        kind: "event",
        by: ME,
        at: AT,
        updated: AT,
        title: "开幕夜",
        about: "",
        status: "event",
        city: CITY,
        list: [conn(EVENT, NOTE), conn(EVENT, LINK), conn(EVENT, PHOTO)],
        in: [],
        ev,
        pending: false,
      },
    ],
    [
      TOPIC,
      {
        id: TOPIC,
        ref: `${ME}~t1`,
        kind: "channel",
        by: ME,
        at: AT - 3_600_000,
        updated: AT - 3_600_000,
        title: "城史",
        about: "",
        status: "open",
        city: CITY,
        list: [],
        in: [],
        pending: false,
      },
    ],
  ]);
  const blocks = new Map<string, ArcBlock>([
    [NOTE, block(NOTE, "text", "会议笔记", "第一段\n第二段")],
    [LINK, block(LINK, "link", "开幕回顾", "", "https://example.org/a")],
    [PHOTO, { ...block(PHOTO, "image", "合影", ""), w: 4, h: 3 }],
  ]);
  const world: ArcWorld = {
    chans,
    blocks,
    conns: new Map(),
    comments: new Map(),
    cities: new Map([[CITY, { id: CITY, name: "测试城", members: new Set([ME]), coordinators: new Set() }]]),
    events: new Map([[EVENT, ev]]),
  };
  const api: ArchiveApi = {
    me: ME,
    pref: {},
    setPref: () => {},
    world: () => world,
    here: () => ({ id: CITY, name: "测试城", member: true, steward: false }),
    load: () => {},
    watch(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    canAdd: () => true,
    canAddSome: () => true,
    canTalk: () => true,
    seen: () => true,
    canMark: (_w, b) => b.by === ME,
    canShare: () => true,
    canFile: () => false,
    localOnly: () => false,
    dests: () => [
      { id: EVENT, kind: "event", title: "开幕夜", start: AT, tz: "UTC", files: false },
      { id: TOPIC, kind: "topic", title: "城史", files: false },
    ],
    have: () => [],
    people: () => [ME],
    peopleOf: () => [ME],
    aiPolicy: () => undefined,
    tidyOn: () => false,
    tapeOf: () => null,
    decksOf: () => [],
    flipFor: () => null,
    versionsOf: () => [],
    canDeck: () => false,
    newChannel: async () => TOPIC,
    async addItem(chan, item, priv = false) {
      added.push({ chan, item, priv });
      return "d".repeat(64);
    },
    connect: async () => {},
    edit: async () => {},
    setStatus: async () => {},
    comment: async () => {},
    mark: async () => {},
    fillCard: async () => {},
    canCard: () => false,
    card: async () => null,
    readFile: async () => undefined,
    design: async () => {
      throw new Error("the city's services are not carried yet");
    },
    saveFlip: async () => {},
  };
  return { api, added };
}

/** The shell's `os`, as far as these screens ask: the city, names, moving, sheets. */
function osOf(went: string[], shown: string[] = []): ViewOs {
  const city = { id: CITY, name: "测试城", member: true, steward: false, members: new Set([ME]) } as unknown as OsCity;
  const never = () => () => {};
  return {
    app: "archive",
    manifest: { id: "archive", name: "档案馆", reads: [], frame: "own" },
    me: () => ({ id: ME, name: "" }),
    name: (did, fallback) => fallback ?? `…${did.slice(-6)}`,
    who: (did) => did,
    seat: () => null,
    // A picture is shown from this device by its CID: an address made for it, let go when it is no longer drawn.
    file: async (cid, type) => {
      shown.push(`${cid} ${type}`);
      return cid === PHOTO_CID ? { url: "blob:photo", release: () => {} } : undefined;
    },
    title: () => "archive",
    toast: () => {},
    go: (path) => void went.push(path),
    sheet: () => () => {},
    onBatch: never,
    versionOf: () => 0,
    city: { now: () => city, ready: () => true, on: never, get: () => city, list: () => [city] } as unknown as ViewOs["city"],
    circle: { on: never },
  };
}

/** Draws the archive's page at `sub`, as the shell would. */
async function draw(api: ArchiveApi, sub = "", went: string[] = [], shown: string[] = []): Promise<HTMLElement> {
  const Page = (await views.archive?.load()) as unknown as (props: { os: ViewOs; api: ArchiveApi; sub: string }) => null;
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  await act(async () => root?.render(createElement(Page, { os: osOf(went, shown), api, sub })));
  return box;
}

test("the shelf draws the city's event with its materials, and the person's own topic", async () => {
  const went: string[] = [];
  const box = await draw(archive().api, "", went);
  await drawn(box, ".ar-shelf-row");
  expect(box.querySelector(".ar-bar h1")?.textContent).toBe("archive");
  const rows = [...box.querySelectorAll(".ar-shelf-row")];
  expect(rows.map((r) => r.querySelector(".ar-shelf-t")?.textContent)).toEqual(["开幕夜", "城史"]);
  // The event's row counts its materials by kind: one link, one text.
  expect(rows[0]?.querySelector(".ar-inv")?.textContent).toContain("链接");
  expect(rows[0]?.querySelector(".ar-inv")?.textContent).toContain("文字");
  // Someone who may add somewhere has 添加素材.
  expect(box.querySelector(".ar-add-b")).not.toBeNull();
  // A row opens its event's page through the shell, at V0.2's address.
  (rows[0] as HTMLElement).click();
  expect(went).toEqual([`archive/c/${EVENT}`]);
});

test("an item opens on its page, in the event it was opened from, and says it has not reached the city yet", async () => {
  const box = await draw(archive().api, `c/${EVENT}/b/${NOTE}`);
  await drawn(box, ".ar-bpage");
  expect(box.querySelector(".ar-text.big")?.textContent).toContain("第二段");
  expect(box.querySelector(".ar-bnav a")?.textContent).toContain("开幕夜");
  expect(box.querySelector(".ar-bside .unsent")).not.toBeNull();
  // Its author may hide it and delete it.
  expect(box.querySelector(".ar-state")?.textContent).toContain("隐藏");
  expect(box.querySelector(".ar-drop")).not.toBeNull();
});

test("a note written in the add sheet reaches the api, into the topic it was opened from", async () => {
  const { api, added } = archive();
  const box = await draw(api, `c/${TOPIC}`);
  await drawn(box, ".ar-add-b");
  (box.querySelector(".ar-add-b") as HTMLElement).click();
  await vi.waitFor(() => expect(document.querySelector(".aa-in")).not.toBeNull(), { timeout: 5000 });
  const input = document.querySelector(".aa-in") as HTMLTextAreaElement;
  input.value = "今天的会议：定下了开幕夜的流程";
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await vi.waitFor(() => expect(document.querySelector(".aa-go")).not.toBeNull(), { timeout: 5000 });
  (document.querySelector(".aa-go") as HTMLElement).click();
  await vi.waitFor(() => expect(added).toHaveLength(1), { timeout: 5000 });
  expect(added[0]?.chan).toBe(TOPIC);
  expect(added[0]?.item).toMatchObject({ kind: "text", body: "今天的会议：定下了开幕夜的流程" });
});

test("a picture is drawn from this device by its CID, through os.file, with V0.2's markup", async () => {
  const shown: string[] = [];
  const box = await draw(archive().api, `c/${EVENT}/b/${PHOTO}`, [], shown);
  await drawn(box, ".ar-bpage img");
  expect(shown).toContain(`${PHOTO_CID} image/jpeg`);
  const img = box.querySelector(".ar-bpage img") as HTMLImageElement;
  expect(img.getAttribute("src")).toBe("blob:photo");
  expect(img.getAttribute("alt")).toBe("合影");
});

test("an item the city keeps from V0.2 is marked 旧版, says why it cannot be changed, and offers no editing, hiding or deleting", async () => {
  const { api } = archive();
  const world = api.world();
  const was = world.blocks.get(NOTE);
  if (!was) throw new Error("no note");
  const old = `did:v02:${"a".repeat(64)}`;
  (world.blocks as Map<string, ArcBlock>).set(NOTE, { ...was, by: old, ref: `${old}~n1`, sharer: { by: old }, pending: false, archived: true });
  const kept: ArchiveApi = { ...api, canShare: (_w, b) => !b?.archived };
  const box = await draw(kept, `c/${EVENT}/b/${NOTE}`);
  await drawn(box, ".ar-bpage");
  const side = box.querySelector(".ar-bside") as HTMLElement;
  expect(side.textContent).toContain("这件素材来自旧版，作者还没有升级，暂时不能修改、隐藏或删除。");
  expect(side.querySelector(".ar-tag")?.textContent).toBe("旧版");
  // Not the person's to edit, hide or delete; its sharer cannot be changed either.
  expect(box.querySelector("[data-edit]")).toBeNull();
  expect(box.querySelector(".ar-state")).toBeNull();
  expect(box.querySelector(".ar-drop")).toBeNull();
});

/** Opens the add sheet from the topic's page and gives its box and its 不公开 switch. */
async function addSheet(api: ArchiveApi): Promise<{ input: HTMLTextAreaElement; priv: HTMLElement }> {
  const box = await draw(api, `c/${TOPIC}`);
  await drawn(box, ".ar-add-b");
  await act(async () => (box.querySelector(".ar-add-b") as HTMLElement).click());
  await vi.waitFor(() => expect(document.querySelector(".aa-in")).not.toBeNull(), { timeout: 5000 });
  const priv = document.querySelector("#aa-priv") as HTMLElement;
  return { input: document.querySelector(".aa-in") as HTMLTextAreaElement, priv };
}
/** Types into the box as a person does: React hears the input event. */
const type = async (input: HTMLTextAreaElement, text: string): Promise<void> => {
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  await act(async () => {
    set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

test("text typed in the add sheet shows 添加 at once, without Enter, and pressing it adds what was typed", async () => {
  const { api, added } = archive();
  const { input } = await addSheet(api);
  // Nothing typed: nothing to add, no button.
  expect(document.querySelector(".aa-go")).toBeNull();
  await type(input, "https://example.org/walkthrough 开幕夜的流程");
  // One link and one text: the button counts what the text would put into the tray.
  const go = document.querySelector(".aa-go") as HTMLButtonElement;
  expect(go.textContent).toBe("添加 2 件");
  expect(go.disabled).toBe(false);
  await act(async () => go.click());
  await vi.waitFor(() => expect(added).toHaveLength(2), { timeout: 5000 });
  expect(added.map((a) => [a.chan, a.item.kind])).toEqual([
    [TOPIC, "link"],
    [TOPIC, "text"],
  ]);
  expect(added[1]?.item).toMatchObject({ body: "开幕夜的流程" });
  expect(input.value).toBe("");
});

test("不公开 is a switch, off by default: items are added public unless it is turned on", async () => {
  const { api, added } = archive();
  const { input, priv } = await addSheet(api);
  expect(priv.getAttribute("role")).toBe("switch");
  expect(priv.getAttribute("aria-checked")).toBe("false");
  expect(document.querySelector("label[for=aa-priv]")?.textContent).toBe("不公开");
  await type(input, "公开的笔记");
  await act(async () => (document.querySelector(".aa-go") as HTMLElement).click());
  await vi.waitFor(() => expect(added).toHaveLength(1), { timeout: 5000 });
  expect(added[0]?.priv).toBe(false);

  // Turned on, the next batch is added private.
  await act(async () => (document.querySelector(".aa-done-a button:last-child") as HTMLElement).click());
  const again = document.querySelector("#aa-priv") as HTMLElement;
  await act(async () => again.click());
  expect(again.getAttribute("aria-checked")).toBe("true");
  await type(document.querySelector(".aa-in") as HTMLTextAreaElement, "只给协调者看");
  await act(async () => (document.querySelector(".aa-go") as HTMLElement).click());
  await vi.waitFor(() => expect(added).toHaveLength(2), { timeout: 5000 });
  expect(added[1]).toMatchObject({ priv: true, item: { kind: "text", body: "只给协调者看" } });
});

test("an event's page writes its time in the event's own zone, with the zone when the device's differs", async () => {
  const { api } = archive();
  const ev = api.world().chans.get(EVENT)?.ev as { tz: string };
  // Kiritimati is 14 hours ahead of UTC: 04:00 UTC on Wednesday 18 November is 18:00 there.
  ev.tz = "Pacific/Kiritimati";
  const box = await draw(api, `c/${EVENT}`);
  await drawn(box, ".ar-ev-meta");
  expect(box.querySelector(".ar-ev-meta")?.textContent).toContain("周三 18:00 (GMT+14:00)");
  await act(async () => root?.unmount());

  // In the device's own zone there is no zone to write.
  ev.tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const here = await draw(api, `c/${EVENT}`);
  await drawn(here, ".ar-ev-meta");
  expect(here.querySelector(".ar-ev-meta")?.textContent).not.toContain("GMT");
});

test("an event's page has its sections' headings and no row of chips repeating them; a link with no picture has no picture box", async () => {
  const box = await draw(archive().api, `c/${EVENT}`);
  await drawn(box, ".ar-sec");
  expect(box.querySelector(".ar-jump, .ar-chip")).toBeNull();
  expect([...box.querySelectorAll(".ar-sec h3")].map((h) => h.textContent)).toEqual(["图片1", "链接1", "文字1"]);
  const link = box.querySelector(".ar-lk") as HTMLElement;
  expect(link.classList.contains("bare")).toBe(true);
  expect(link.querySelector(".ar-lk-pic")).toBeNull();
  expect(link.querySelector("b")?.textContent).toBe("开幕回顾");
  expect(link.querySelector(".ar-lk-site")?.textContent).toBe("example.org");
});
