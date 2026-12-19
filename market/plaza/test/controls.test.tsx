// @vitest-environment happy-dom

import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { PlazaControls, type WorkFilter } from "../src/client/controls.tsx";
import { initialFilter } from "../src/client/store.ts";
import { DEFAULT_CONFIG, type Plaza, type ShowcaseEvent } from "../src/model.ts";
import { recommendAlbums } from "../src/recommend.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = domain("plaza");
let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function event(title: string, start: number, tz = "UTC"): ShowcaseEvent {
  return {
    id: title,
    title,
    start,
    tz,
    end: start + 3600000,
    place: "",
    state: "ended",
    seriesKey: "",
    href: "",
    photos: [{ id: title, cid: title, mime: "image/png", url: "", w: 200, h: 300 }],
    realPhotos: 1,
    count: 1,
    people: 0,
    pinned: false,
    pinOrder: 0,
    explicit: "auto",
    shown: true,
  };
}

const events = [
  event("Evening", Date.UTC(2025, 11, 31, 21), "Etc/GMT-4"),
  event("Early", Date.UTC(2025, 11, 31, 19), "Etc/GMT-4"),
  event("Studio", Date.UTC(2026, 0, 1, 11)),
  event("Reading", Date.UTC(2026, 0, 3, 16)),
  event("Empty", Date.UTC(2026, 0, 5)),
];
test("recommendations count visible works, honor pins, and prefer live photos outside the opening wall", () => {
  const albumEvents = events.map((e) => ({ ...e, pinned: e.title === "Reading" }));
  const item = (eventId: string, id: string, kind: "article" | "photo" | "video") => ({
    eventId,
    id,
    blockId: id,
    kind,
    at: 0,
    title: id,
    cover: { cid: id, mime: "image/jpeg", w: 400, h: 300 },
  });
  const front = item("Early", "front", "photo");
  const story = item("Early", "story", "article");
  const albums = recommendAlbums(
    [front, story, item("Reading", "clip", "video"), item("Early", "side", "photo"), item("missing", "missing", "photo")],
    albumEvents,
    [front],
  );
  expect(albums.map((x) => [x.event.id, x.count, x.cover?.cid])).toEqual([
    ["Reading", 1, "clip"],
    ["Early", 3, "side"],
  ]);
  expect(recommendAlbums([story], albumEvents, [story]).map((x) => x.cover?.cid)).toEqual(["story"]);
  expect(recommendAlbums([], albumEvents, [])).toEqual([]);
});

const counts = new Map([
  ["Evening", 2],
  ["Early", 1],
  ["Studio", 3],
  ["Reading", 1],
]);

function Render({
  page,
  changed,
  reveal,
}: {
  page: Parameters<typeof PlazaControls>[0]["page"];
  changed: (x: WorkFilter) => void;
  reveal: () => void;
}) {
  const [filter, set] = useState<WorkFilter>(initialFilter);
  return (
    <PlazaControls
      page={page}
      events={events}
      counts={counts}
      filter={filter}
      change={(next) => {
        set(next);
        changed(next);
      }}
      fresh={3}
      reveal={reveal}
    />
  );
}

async function draw(mine = false, closed = false) {
  const reveal = vi.fn(),
    go = vi.fn(),
    useFile = vi.fn((cid: string) => `blob:${cid}`);
  const page = {
    ...standardKit({
      useFile,
      go,
      useCity: hookOf({ did: "city", name: "Zuzalu", loaded: true, resident: true, roles: [], ...(closed ? { closed: 1 } : {}) }),
    }),
    t,
    usePlaza: hookOf<Plaza>({ city: null, config: DEFAULT_CONFIG, coming: [], residents: [], events, mine }),
  };
  const changed = vi.fn();
  const box = document.createElement("div");
  document.body.append(box);
  const mounted = createRoot(box);
  root = mounted;
  await act(async () => mounted.render(<Render page={page} changed={changed} reveal={reveal} />));
  return { changed, reveal, go, useFile };
}

const button = (selector: string): HTMLElement => {
  const node = document.querySelector<HTMLElement>(selector);
  if (!node) throw new Error(selector);
  return node;
};
async function click(selector: string) {
  await act(async () => {
    button(selector).focus();
    button(selector).click();
  });
  await act(async () => {
    await new Promise((done) => setTimeout(done, 0));
  });
}
function enter(selector: string, text: string) {
  const node = document.querySelector<HTMLInputElement>(selector);
  if (!node) throw new Error(selector);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(node, text);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return node;
}

test("the event picker shows only matching work counts, uses each event's local day, and preserves the active kind", async () => {
  const { changed, useFile } = await draw();
  expect(useFile).not.toHaveBeenCalled();
  await click(".pz-filters");
  await click(".pz-sort button:nth-of-type(3)");
  expect(changed).toHaveBeenLastCalledWith({ ...initialFilter, kind: "recap" });
  await click(".pz-filters");
  await click(".pz-sort button:nth-of-type(4)");
  expect(changed).toHaveBeenLastCalledWith({ ...initialFilter, kind: "article" });
  await click(".pz-event-button");
  const options = () => Array.from(document.querySelectorAll(".pz-event-detail > span"), (n) => n.textContent);
  expect(options()).toEqual(["Reading", "Studio", "Evening", "Early"]);
  expect(document.querySelector(".pz-event-options")?.textContent).toContain(t("{n, plural, one {# work} other {# works}}", { n: 3 }));
  await click(".pz-event-tools button");
  expect(options()).toEqual(["Reading", "Studio", "Evening"]);
  await click('[data-day="2026-01-01"] button');
  expect(options()).toEqual(["Studio", "Evening"]);
  expect(button('[data-day="2026-01-02"] button').hasAttribute("disabled")).toBe(true);
  await click('[data-day="2026-01-01"] button');
  expect(options()).toEqual(["Reading", "Studio", "Evening"]);
  await click(".ui-cal-navb:first-child");
  expect(options()).toEqual(["Early"]);
  await click(".ui-cal-navb:last-child");
  enter(".pz-event-tools input", "even");
  expect(options()).toEqual(["Evening"]);
  await click(".pz-event-options button");
  expect(changed).toHaveBeenLastCalledWith({ ...initialFilter, kind: "article", event: "Evening" });
  await click(".pz-scope > button:last-child");
  expect(changed).toHaveBeenLastCalledWith({ ...initialFilter, kind: "article" });
});

test("works search, sort and queued arrivals are independent", async () => {
  const { changed, reveal } = await draw();
  enter(".pz-main-find input", "river");
  await click(".pz-filters");
  expect(document.querySelector<HTMLInputElement>('.pz-sort input[value="recommended"]')?.checked).toBe(true);
  await click('.pz-sort input[value="oldest"]');
  expect(changed).toHaveBeenLastCalledWith({ ...initialFilter, sort: "oldest", query: "river" });
  expect(button(".pz-fresh").textContent).toBe(t("{n, plural, one {# new work} other {# new works}}", { n: 3 }));
  await click(".pz-fresh");
  expect(reveal).toHaveBeenCalledOnce();
  await click(".pz-main-find button");
  expect(changed).toHaveBeenLastCalledWith({ ...initialFilter, sort: "oldest" });
});

test("narrow screens open a sheet and support keyboard selection", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const { changed } = await draw();
  await click(".pz-event-button");
  const input = enter(".pz-event-sheet input", "reading");
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(changed).toHaveBeenCalledWith({ ...initialFilter, event: "Reading" });
});

test.each([
  [false, false],
  [true, false],
  [true, true],
])("setup has a live curator gate (curator %s, closed %s)", async (mine, closed) => {
  const { go } = await draw(mine, closed);
  await click(".pz-filters");
  const setup = document.querySelector<HTMLButtonElement>(".pz-sort button:not([aria-pressed])");
  expect(!!setup).toBe(mine && !closed);
  if (setup) {
    await act(async () => setup.click());
    expect(go).toHaveBeenCalledWith("/plaza/pick");
  }
});
