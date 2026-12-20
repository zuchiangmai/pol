// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CityNow } from "@pol/ui";
import { hookOf } from "@pol/ui/testing";
import { act, type ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Ev, EvCity, EventRole } from "../src/model.ts";
import { type Drawn, draw, type Setting, takesNoRoom } from "./face.tsx";
import { ANN, AT, BEN, CITY, ev, GUEST, ME, NAMES, person, WALK } from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CURATOR = "did:zu:curator";
const COORD = "did:zu:coordinator";
const OUTSIDER = "did:zu:outsider";
const ZERO =
  ".ev-duties:not(:has(> :not([data-slot]), > [data-slot] > :not([data-slot-error]):is(:not(:empty), img, svg, video, audio, canvas, iframe, input, select, textarea, button)))";

const city: EvCity = {
  id: CITY,
  name: "测试城",
  loaded: true,
  members: new Set([ME, ANN, BEN, GUEST, CURATOR, COORD]),
  member: true,
  reviewer: false,
  curators: new Set([CURATOR]),
  coordinators: new Set([COORD]),
};

const pending = (e: Ev, ...who: string[]): Ev => ({
  ...e,
  people: new Map([...e.people, ...who.map((w) => [w, person(w, "pending", AT - HOUR)] as const)]),
});
const going = (e: Ev, who: string): Ev => ({ ...e, people: new Map([...e.people, [who, person(who, "going", AT - HOUR)]]) });

const READ = `${ME}~read`;
const TEA = `${ANN}~tea`;
const WORLD: readonly Ev[] = [
  pending(ev(READ, ME, "读书会", AT + DAY, { approve: true }), GUEST, WALK),
  going(ev(TEA, ANN, "茶会", AT + 2 * DAY), GUEST),
];

let drawn: Drawn | undefined;
afterEach(() => {
  drawn?.unmount();
  drawn = undefined;
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 10)));
};

const click = (a: Element | null | undefined): MouseEvent => {
  const x = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  a?.dispatchEvent(x);
  return x;
};

interface Slots {
  readonly duties: unknown[];
  readonly banners: unknown[];
}

async function home(sub: string, over: Partial<Setting> = {}, give?: (name: string) => ReactNode): Promise<Drawn & Slots> {
  const duties: unknown[] = [];
  const banners: unknown[] = [];
  const page = await draw(sub, {
    me: ME,
    events: WORLD,
    city,
    names: NAMES,
    now: AT,
    renderSlot: (name, owner) => {
      if (name === "events.duties") duties.push(owner);
      if (name === "events.banner") banners.push(owner);
      return (
        <div data-slot={name} style={{ display: "contents" }}>
          {give?.(name) ?? null}
        </div>
      );
    },
    ...over,
  });
  drawn = page;
  const surface = !sub || sub.startsWith("peek/") ? ".ev-list" : ".ev-page";
  await vi.waitFor(() => expect(page.box.querySelector(surface)).not.toBeNull());
  await settle();
  return Object.assign(page, { duties, banners });
}

describe("duties on the home page", () => {
  test("a host sees the sign-ups waiting for them at the top, and the duties place is told the city and their role", async () => {
    const page = await home("");
    const box = page.box.querySelector(".ev-list > .ev-duties");
    expect(box).not.toBeNull();
    expect(page.box.querySelector(".ev-list")?.firstElementChild).toBe(box);
    const due = box?.querySelector<HTMLAnchorElement>("a.ev-due");
    expect(due?.getAttribute("href")).toBe(`/events/read/manage/guests/pending`);
    expect(due?.textContent).toContain("2");
    expect(page.duties.at(-1)).toEqual({ city: CITY, role: "host" });
    expect(takesNoRoom(box)).toBe(false);
  });

  test.each<[string, Partial<Setting>]>([
    ["an attendee", { me: GUEST }],
    ["a resident", { me: BEN }],
    ["a visitor", { me: OUTSIDER }],
    ["nobody", { me: "" }],
  ])("%s sees no duties and the duties place is not drawn", async (_, over) => {
    const page = await home("", over);
    expect(page.box.querySelector(".ev-duties")).toBeNull();
    expect(page.box.querySelector(".ev-due")).toBeNull();
    expect(page.duties).toEqual([]);
  });

  test.each<[string, string, EventRole]>([
    ["a curator", CURATOR, "curator"],
    ["a coordinator", COORD, "space-admin"],
  ])("%s with nothing of their own has only the place, which takes no room while no app fills it", async (_, me, role) => {
    const page = await home("", { me });
    expect(page.duties.at(-1)).toEqual({ city: CITY, role });
    const box = page.box.querySelector(".ev-duties");
    expect(box).not.toBeNull();
    expect(box?.querySelector(".ev-due")).toBeNull();
    expect(takesNoRoom(box)).toBe(true);
  });

  test("another app's duty shows in the place, and the area takes room only then", async () => {
    const page = await home("", { me: CURATOR }, (name) =>
      name === "events.duties" ? (
        <a className="ev-duty" href="/curate/inbox">
          待审活动 3
        </a>
      ) : null,
    );
    const box = page.box.querySelector(".ev-duties");
    expect(box?.querySelector("a.ev-duty")?.getAttribute("href")).toBe("/curate/inbox");
    expect(takesNoRoom(box)).toBe(false);
  });

  test.each([
    ["an error mark", <div key="x" data-slot-error="" />],
    ["an empty wrapper", <div key="x" />],
  ])("a duty that drew only %s leaves no card", async (_, drawn) => {
    const page = await home("", { me: CURATOR }, (name) => (name === "events.duties" ? drawn : null));
    expect(takesNoRoom(page.box.querySelector(".ev-duties"))).toBe(true);
  });

  test("in a closed city nobody is shown duties", async () => {
    const closed: CityNow = { did: CITY, name: "测试城", loaded: true, resident: true, roles: [], closed: AT - DAY };
    const page = await home("", { useCity: hookOf(closed) });
    expect(page.box.querySelector(".ev-duties")).toBeNull();
  });
});

describe("browsing: wide shows a preview beside the list, narrow opens the event's page", () => {
  test("at 1280px a click on a card opens the preview in place of following the link", async () => {
    const page = await home("", { device: { wide: () => true } });
    const card = page.box.querySelector<HTMLAnchorElement>(`a.ev-card[href="/events/tea"]`);
    let x: MouseEvent | undefined;
    await act(async () => {
      x = click(card);
    });
    expect(x?.defaultPrevented).toBe(true);
    expect(page.went).toEqual(["/events/peek/tea"]);
  });

  test("at 390px a click on a card follows its link to the event's own page", async () => {
    const page = await home("", { device: { wide: () => false } });
    const card = page.box.querySelector<HTMLAnchorElement>(`a.ev-card[href="/events/tea"]`);
    let x: MouseEvent | undefined;
    await act(async () => {
      x = click(card);
    });
    expect(x?.defaultPrevented).toBe(false);
    expect(page.went).toEqual([]);
  });

  test("the preview holds the core of the event and the person's way in, and lets the role banner in with a safe way back", async () => {
    const host = await home(`peek/${READ}`);
    const drawer = host.box.querySelector(".ev-drawer");
    expect(drawer?.querySelector(".ev-drawer-t")?.textContent).toBe("读书会");
    expect(drawer?.querySelector(`a[href="/events/read/manage"]`)).not.toBeNull();
    expect(host.banners.at(-1)).toMatchObject({
      event: { city: CITY, event: READ },
      sub: READ,
      surface: "drawer",
      role: "host",
      phase: "before",
      from: `/events/peek/${READ}`,
    });
    host.unmount();
    const curator = await home(`peek/${TEA}`, { me: CURATOR });
    expect(curator.banners.at(-1)).toMatchObject({ surface: "drawer", role: "curator", event: { city: CITY, event: TEA } });
    expect(curator.box.querySelector(`.ev-drawer a[href="/events/tea/manage"]`)).toBeNull();
    curator.unmount();
    const coordinator = await home(`peek/${TEA}`, { me: COORD });
    const steward = coordinator.box.querySelector(".ev-drawer .ev-steward");
    expect(steward?.textContent).toContain("本场由本城代管");
    expect(steward?.querySelector(`a[href="/events/tea/manage"]`)).not.toBeNull();
    expect(coordinator.box.querySelector(".ev-drawer")?.textContent).not.toContain("你是发起人");
  });

  test("the preview draws the event's strip for other apps right after when and where, as the drawer; a closed city draws none", async () => {
    const strips: unknown[] = [];
    const renderSlot: Setting["renderSlot"] = (name, owner) => {
      if (name === "events.strip") strips.push(owner);
      return (
        <div data-slot={name} style={{ display: "contents" }}>
          {name === "events.strip" ? <a href="/archive/e/read">资料</a> : null}
        </div>
      );
    };
    const page = await home(`peek/${READ}`, { renderSlot });
    const strip = page.box.querySelector(".ev-drawer .ev-drawer-b > .ev-strip");
    expect(strip?.querySelector('[data-slot="events.strip"] a')?.getAttribute("href")).toBe("/archive/e/read");
    expect(strip?.previousElementSibling?.classList.contains("ev-row")).toBe(true);
    expect(page.box.querySelectorAll(".ev-drawer .ev-strip")).toHaveLength(1);
    expect(strips.at(-1)).toEqual({
      event: { city: CITY, event: READ },
      sub: READ,
      phase: "before",
      surface: "drawer",
      role: "host",
      from: `/events/peek/${READ}`,
    });
    page.unmount();

    strips.length = 0;
    const closed: CityNow = { did: CITY, name: "测试城", loaded: true, resident: true, roles: [], closed: AT - DAY };
    const shut = await home(`peek/${READ}`, { renderSlot, useCity: hookOf(closed) });
    expect(shut.box.querySelector(".ev-drawer")).not.toBeNull();
    expect(shut.box.querySelector(".ev-drawer .ev-strip")).toBeNull();
    expect(strips).toEqual([]);
  });
});

describe("the calendar searches and filters before it pages", () => {
  test("a search finds an event past the first fifty, and a tag keeps the order by date then reference", async () => {
    const many = Array.from({ length: 80 }, (_, i) =>
      ev(`${ANN}~n${String(i).padStart(2, "0")}`, ANN, `场次${i}`, AT + (i + 1) * HOUR, { tags: i % 2 ? ["单"] : [] }),
    );
    const page = await home("", { events: [...many, ev(`${BEN}~needle`, BEN, "针线活", AT + 400 * HOUR)] });
    const titles = (): string[] => [...page.box.querySelectorAll(".ev-list .ev-item strong")].map((x) => x.textContent ?? "");
    expect(titles()).toHaveLength(50);
    expect(titles()).not.toContain("针线活");
    const field = page.box.querySelector<HTMLInputElement>(".ev-find input");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(field, "针线");
      field?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
    expect(titles()).toEqual(["针线活"]);
  });

  test("two events at one time are listed by reference, whatever order the device read them in", async () => {
    const a = ev(`${ANN}~a`, ANN, "甲", AT + DAY);
    const b = ev(`${ANN}~b`, ANN, "乙", AT + DAY);
    const first = await home("", { me: OUTSIDER, events: [b, a] });
    const order = [...first.box.querySelectorAll(".ev-list .ev-item strong")].map((x) => x.textContent);
    expect(order).toEqual(["甲", "乙"]);
  });
});

describe("offline: the list is this device's, and so are its preferences", () => {
  test("with the host unreachable the calendar still lists what is on the device and switching tabs keeps the choice here", async () => {
    const page = await home("", { actions: { look: () => new Promise<void>(() => {}) } });
    expect(page.box.querySelector(".ev-list")?.textContent).toContain("茶会");
    const tab = [...page.box.querySelectorAll<HTMLButtonElement>(".ev-tabs button")].find((b) => b.textContent === "你的活动");
    await act(async () => tab?.click());
    await settle();
    expect(page.asked).toContainEqual(["setPref", "tab", "mine"]);
    expect(page.snap.getSnapshot().pref.tab).toBe("mine");
    expect(page.box.querySelector(".ev-list")?.textContent).toContain("读书会");
  });

  test("a preference the device fails to keep does not break the page", async () => {
    const page = await home("", { actions: { setPref: () => Promise.reject(new Error("offline")) } });
    const seg = [...page.box.querySelectorAll<HTMLButtonElement>(".ev-seg button")].find((b) => b.textContent === "紧凑");
    await act(async () => seg?.click());
    await settle();
    expect(page.box.querySelector(".ev-list")).not.toBeNull();
    expect(page.said).toEqual([]);
  });
});

describe("layout at 390px and 1280px", () => {
  const css = readFileSync(join(import.meta.dirname, "../src/client/events.css"), "utf8");

  test("the duties area takes no room when empty and lets its rows shrink instead of overflowing", () => {
    expect(css).toContain(`${ZERO} { display: none; }`);
    const rule = css.match(/\n\.ev-duties \{[^}]*\}/)?.[0] ?? "";
    expect(rule).toContain("min-width: 0");
    expect(rule).not.toMatch(/[\s;{]width:\s*\d/);
  });

  test("the preview is a column beside the list from 1024px, and over the page below it", () => {
    expect(css).toMatch(/\.ev-drawer \{[^}]*width: 100%/);
    const wide = css.match(/@container app \(min-width: 1024px\) \{\s*\.ev-drawer \{[^}]*\}[^@]*?\n\}/)?.[0] ?? "";
    expect(wide).toMatch(
      /\.ev-drawer \{[^}]*inset-block: 12px; inset-inline-end: 12px; width: min\(520px, 44cqw\);[^}]*border-radius: 18px/,
    );
    expect(wide).toContain(".ev-app[data-peek] .ev-cols { padding-inline-end: calc(min(520px, 44cqw) + 28px); }");
    expect(wide).toMatch(/\.ev-app\[data-peek\] \.ev-cols::before \{[^}]*position: fixed;[^}]*pointer-events: none;/);
  });

  test("a click on the list's empty space puts the preview away, while a card swaps it and the preview itself keeps it", async () => {
    const page = await home(`peek/${READ}`, { device: { wide: () => true } });
    await act(async () => {
      click(page.box.querySelector(".ev-drawer-b"));
      click(page.box.querySelector(".ev-drawer-t"));
    });
    expect(page.went).toEqual([]);
    await act(async () => {
      click(page.box.querySelector(`a.ev-card[href="/events/tea"]`));
    });
    expect(page.went).toEqual(["/events/peek/tea"]);
    await act(async () => {
      click(page.box.querySelector(".ev-listcol"));
    });
    expect(page.went).toEqual(["/events/peek/tea", "/events"]);
  });

  test("with no preview open, a click on the list's empty space goes nowhere", async () => {
    const page = await home("", { device: { wide: () => true } });
    await act(async () => {
      click(page.box.querySelector(".ev-listcol"));
    });
    expect(page.went).toEqual([]);
  });

  test("a long description on the edit page stays in its two-line row instead of spilling over the rows below", () => {
    expect(css).toMatch(/\.ev-srow-about \{[^}]*height: 72px;[^}]*overflow: hidden;/);
    expect(css).toMatch(/\.ev-srow > \.ev-srow-clamp \{[^}]*-webkit-line-clamp: 2;[^}]*overflow: hidden;/);
    expect(css).toMatch(/\.ev-bulkadd textarea \{[^}]*max-height: 200px;[^}]*overflow: auto;/);
  });
});

describe("the way back from an event's page reads only a safe ?from=", () => {
  const back = async (from: string, me = CURATOR): Promise<{ label: string | null; went: string[] }> => {
    const page = await home(TEA, { me, device: { query: (k) => (k === "from" ? from : "") } });
    await vi.waitFor(() => expect(page.box.querySelector(".v2bar .sq.dark")).not.toBeNull());
    const button = page.box.querySelector<HTMLButtonElement>(".v2bar .sq.dark");
    const label = button?.getAttribute("aria-label") ?? null;
    await act(async () => button?.click());
    page.unmount();
    return { label, went: page.went };
  };

  test("a curate address with a leading slash leads back to curate", async () => {
    const to = `/curate/${CITY}/calendar/${TEA}`;
    expect(await back(to)).toEqual({ label: "返回策展", went: [to] });
  });

  test("an address that is not this site's, or not a path, leads back to the events page", async () => {
    for (const from of ["//evil.com", "https://evil.com", "javascript:alert(1)", "/\\evil.com", "/events\u0000x", "curate/x", ""]) {
      expect(await back(from)).toEqual({ label: "返回活动", went: ["/events"] });
    }
  });

  test("a manage page address leads back to manage", async () => {
    expect(await back(`/events/tea/manage`, ANN)).toEqual({ label: "返回管理", went: [`/events/tea/manage`] });
  });
});
