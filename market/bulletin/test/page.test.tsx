// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { applyLanguages, domain } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Board } from "../src/model.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const { BulletinPage } = await import("../src/client/page.tsx");
const { bulletinStore } = await import("../src/client/store.ts");

afterEach(() => document.body.replaceChildren());

const DAY = Date.UTC(2026, 10, 18);
const board = (notices: Board["notices"], can = true): Board => ({
  me: "did:zu:ada",
  city: { id: "did:zu:city", name: "测试城" },
  can,
  residents: 3,
  notices,
  programs: [],
  today: { from: DAY, to: DAY + 86_400_000, events: [], joined: 0, posted: 0 },
});
const notice = (i: number, pending = false) => ({
  id: `did:zu:ada~${i}`,
  by: "did:zu:ada",
  at: DAY + i,
  body: { text: `告示${i}` },
  pending,
});

function draw(source: ReturnType<typeof cell<Board>>, over: Partial<Parameters<typeof BulletinPage>[0]> = {}) {
  const store = bulletinStore().create();
  const calls = { post: [] as string[], takeDown: [] as string[], toast: [] as [string, boolean | undefined][] };
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const props = {
    ...standardKit({ toast: (text: string, bad?: boolean) => void calls.toast.push([text, bad]) }),
    sub: "",
    useBoard: hookOf(source),
    useStore: hookOf(store),
    actions: store.actions,
    post: async (text: string) => {
      calls.post.push(text);
      return { ok: true as const, data: { id: "did:zu:ada~new", code: "new", key: "new", text, at: DAY } };
    },
    takeDown: async (id: string) => {
      calls.takeDown.push(id);
      return { ok: true as const, data: { removed: true, id, code: "1" } };
    },
    t: domain("bulletin"),
    ...over,
  };
  act(() => root.render(<BulletinPage {...props} />));
  return { box, calls, root, props };
}

const texts = (box: HTMLElement): string[] => [...box.querySelectorAll(".bb-note p")].map((p) => p.textContent ?? "");

test("the page follows its board; a notice the city has not kept says so", async () => {
  const source = cell(board([notice(1)]));
  const { box } = draw(source);
  expect(texts(box)).toEqual(["告示1"]);
  act(() => source.set(board([notice(2, true), notice(1)])));
  expect(texts(box)).toEqual(["告示2", "告示1"]);
  expect([...box.querySelectorAll(".bb-note")].map((n) => n.querySelector(".unsent") !== null)).toEqual([true, false]);
});

test("the form reaches post and is emptied once the notice is kept; what post throws is said at the foot of the page", async () => {
  const source = cell(board([]));
  const { box, calls } = draw(source);
  const area = box.querySelector(".bb-compose textarea") as HTMLTextAreaElement;
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setValue?.call(area, "明天集市照常");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => (box.querySelector(".bb-post") as HTMLButtonElement).click());
  expect(calls.post).toEqual(["明天集市照常"]);
  expect(area.value).toBe("");

  const refused = draw(cell(board([])), {
    post: async () => ({
      ok: false as const,
      error: { code: "forbidden" as const, retryable: false, messageKey: "仅协调者可张贴告示" },
    }),
  });
  const theirs = refused.box.querySelector(".bb-compose textarea") as HTMLTextAreaElement;
  act(() => {
    setValue?.call(theirs, "我也想贴");
    theirs.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => (refused.box.querySelector(".bb-post") as HTMLButtonElement).click());
  expect(refused.calls.toast).toEqual([["仅协调者可张贴告示", true]]);
});

test("撤回 asks once more on the sheet, and then reaches takeDown with the notice's id", async () => {
  const { box, calls } = draw(cell(board([notice(1)])));
  act(() => (box.querySelector(".bb-note .bb-off") as HTMLElement).click());
  expect(box.querySelector(".bb-ask")?.textContent).toContain("撤回这条告示？");
  expect(calls.takeDown).toEqual([]);
  await act(async () => (box.querySelector(".bb-ask [data-yes]") as HTMLElement).click());
  expect(calls.takeDown).toEqual(["did:zu:ada~1"]);
  expect(box.querySelector(".bb-ask")).toBeNull();
});

test("withdrawal is available only on my own active notices, including during an identity change", () => {
  const mine = notice(1);
  const theirs = { ...notice(2), by: "did:zu:sam", id: "did:zu:sam~2" };
  const published = { ...notice(3), by: "did:zu:city", id: "did:zu:city~3" };
  const source = cell(board([published, mine, theirs]));
  const { box } = draw(source);
  expect(texts(box)).toEqual(["告示3", "告示1", "告示2"]);
  const available = () => [...box.querySelectorAll(".bb-note")].map((n) => !!n.querySelector("button"));
  expect(available()).toEqual([false, true, false]);
  act(() => box.querySelector<HTMLButtonElement>(".bb-off")?.click());
  expect(box.querySelector(".bb-ask")).not.toBeNull();
  act(() => source.set({ ...board([published, mine, theirs]), me: theirs.by }));
  expect(box.querySelector(".bb-ask")).toBeNull();
  expect(available()).toEqual([false, false, true]);
});

test("in a closed city the notices stay and nothing writes: no box, no 撤回, no way to ask to join a programme; reopened, they are back", async () => {
  const city = cell<CityNow>({ did: "did:zu:city", name: "测试城", loaded: true, resident: true, roles: ["coordinator"], closed: DAY });
  const programs = [{ id: "p1", title: "驻留", from: DAY, to: DAY + 86_400_000 }];
  const { box } = draw(cell({ ...board([notice(1)]), programs }), { useCity: hookOf(city) });
  expect(texts(box)).toEqual(["告示1"]);
  expect(box.querySelector(".bb-compose")).toBeNull();
  expect(box.querySelector(".bb-note .bb-off")).toBeNull();
  expect(box.querySelector(".bb-prog")?.textContent).toContain("驻留");
  expect(box.querySelector("a.bb-prog")).toBeNull();
  act(() => city.set({ did: "did:zu:city", name: "测试城", loaded: true, resident: true, roles: ["coordinator"] }));
  expect(box.querySelector(".bb-compose")).not.toBeNull();
  expect(box.querySelector(".bb-note .bb-off")).not.toBeNull();
  expect(box.querySelector("a.bb-prog")).not.toBeNull();
});

test("new words come with a new t, and the page is not drawn anew: what is typed stays", async () => {
  const { box, root, props } = draw(cell(board([])));
  const area = box.querySelector(".bb-compose textarea") as HTMLTextAreaElement;
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setValue?.call(area, "写了一半");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(box.querySelector(".bb-post")?.textContent).toBe("张贴");
  await applyLanguages(["en"]);
  const t = domain("bulletin");
  act(() => root.render(<BulletinPage {...props} t={(s, v) => t(s, v)} />));
  expect(box.querySelector(".bb-post")?.textContent).toBe("Post");
  expect(box.querySelector(".bb-compose textarea")).toBe(area);
  expect(area.value).toBe("写了一半");
  await applyLanguages(["zh-Hans"]);
});

test("notice links focus the matching item and react to a second search on the same board", () => {
  const panel = cell({
    activePanelId: null,
    app: null,
    rest: "",
    missing: null,
    path: "/bulletin",
    search: "?notice=did%3Azu%3Aada~2",
    hash: "",
    from: undefined,
    move: 1,
    moved: true,
    y: 0,
  });
  const { box } = draw(cell(board([notice(1), notice(2)])), { usePanelInfo: hookOf(panel) });
  const target = () => box.querySelector('.bb-note[aria-current="true"] p')?.textContent;
  expect(target()).toBe("告示2");
  act(() => panel.set({ ...panel.getSnapshot(), search: "?notice=did%3Azu%3Aada~1", move: 2 }));
  expect(target()).toBe("告示1");
  act(() => panel.set({ ...panel.getSnapshot(), search: "?notice=removed", move: 3 }));
  expect(target()).toBeUndefined();
});
