// @vitest-environment happy-dom
//
// Each of the city's screens as the shell draws it today by hand (status.ts,
// chrome.ts), under the made-up data in screens/data.ts: the word beside the
// city's mark, the line under a page's bar, the bar and a page under it, the
// desktop's city button, and the city's sheet in each of its states. The
// rewrite after DeepSeek Harness is held to these pages.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SyncStatus } from "@pol/device";
import { domain } from "@pol/ui/words";
import type { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { appDotOf, barOf, dotOf, h, pageOf, sigilOf, sprite } from "../src/chrome.ts";
import type { FoundCity } from "../src/cities.ts";
import { type CityPlaces, type CityStatus, mountCityStatus } from "../src/status.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

// happy-dom has no <dialog> methods of its own.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute("open");
};

const tOs = domain("os");
const tShell = domain("pol-shell");

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(data.NOW);
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
  delete document.documentElement.dataset.link;
});

interface Shape {
  readonly status?: SyncStatus;
  readonly places?: boolean;
  readonly role?: string;
  readonly visiting?: boolean;
  readonly waiting?: boolean;
  readonly about?: string;
  readonly fresh?: boolean;
  readonly search?: CityPlaces["search"];
  readonly apply?: CityPlaces["apply"];
}

function rig(shape: Shape = {}): { status: CityStatus; emit(next: SyncStatus): void } {
  let now = shape.status ?? data.UP;
  const handlers: Array<() => void> = [];
  const ctx = {
    get: (name: string) => (name === "sync" ? { status: () => now } : undefined),
    on: (_event: string, fn: () => void) => handlers.push(fn),
    effect: (start: () => () => void) => start(),
  } as unknown as Context;
  const places: CityPlaces = {
    here: () => data.HERE.did,
    role: () => shape.role,
    visiting: () => shape.visiting ?? false,
    waiting: () => shape.waiting ?? false,
    known: () =>
      data.OTHERS.map((o) => ({
        did: o.did,
        name: o.name,
        role: o.standing === "resident" ? tOs("居民") : tOs("参观"),
        fresh: shape.fresh ?? o.fresh,
        member: o.member,
      })),
    fresh: () => shape.fresh ?? true,
    sigil: (did, size) => sigilOf(did, size),
    go: () => undefined,
    add: async () => false,
    search: shape.search ?? (async () => undefined),
    pick: () => undefined,
    forget: () => undefined,
    apply: shape.apply ?? (async () => undefined),
  };
  const status = mountCityStatus(
    ctx,
    { name: () => data.HERE.name, sigil: (size) => sigilOf(data.HERE.did, size), about: () => shape.about ?? data.HERE.about },
    shape.places === false ? undefined : places,
  );
  return {
    status,
    emit(next) {
      now = next;
      for (const fn of handlers) fn();
    },
  };
}

const sheetHtml = (): string => lines((document.querySelector(".city-sheet") as HTMLDialogElement).outerHTML);

const env = (status: CityStatus) => ({
  backTitle: () => tOs("返回桌面"),
  back: () => undefined,
  cityName: () => data.HERE.name,
  citySigil: (size: number) => sigilOf(data.HERE.did, size),
  status,
});

/** The word beside the city's mark under `status`, once records on their way have waited. */
function word(status: SyncStatus, fresh = false): string {
  const { status: s, emit } = rig({ status: data.UP, fresh });
  const node = s.word();
  document.body.append(node);
  emit(status);
  vi.advanceTimersByTime(1600);
  return lines(node.outerHTML);
}

/** The line under a page's bar under `status`. */
function line(status: SyncStatus): string {
  const { status: s, emit } = rig({ status: data.UP, fresh: false });
  const node = s.line();
  document.body.append(node);
  emit(status);
  vi.advanceTimersByTime(1600);
  return lines(node.outerHTML);
}

/** The desktop's city button, as the desktop draws it (packages/client/ui-desk index.ts `top`), for a visitor. */
function deskButton(waits: boolean): string {
  const { status } = rig({ status: data.DOWN, fresh: false });
  const visiting = h("span", { class: "city-visit" }, waits ? tOs("待准入") : tOs("参观"));
  const button = h(
    "button",
    { class: "city-btn", title: tShell("本城"), onclick: () => status.open() },
    h("i", { class: "city-sig" }, sigilOf(data.HERE.did, 28)),
    h("span", {}, data.HERE.name),
    visiting,
    status.word(),
    h("i", { class: "chev" }, sprite("i-down")),
  );
  document.body.append(button);
  return lines(button.outerHTML);
}

async function found(text: string, answers: readonly FoundCity[] | undefined, submit = false): Promise<string> {
  const { status } = rig({ role: tOs("居民"), fresh: false, search: async () => answers });
  status.open();
  const field = document.querySelector(".city-add input") as HTMLInputElement;
  field.value = text;
  field.dispatchEvent(new Event("input"));
  await vi.advanceTimersByTimeAsync(300);
  if (submit) {
    (document.querySelector(".city-add") as HTMLFormElement).dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.advanceTimersByTimeAsync(10);
  }
  return sheetHtml();
}

const SCREENS: Readonly<Record<string, () => string | Promise<string>>> = {
  "word-none": () => word(data.UP),
  "word-offline": () => word(data.DOWN),
  "word-sending": () => word(data.SENDING),
  "word-news": () => word(data.UP, true),
  "line-none": () => line(data.UP),
  "line-first": () => line(data.FIRST),
  "line-sending": () => line(data.SENDING),
  "line-done": () => {
    const { status: s, emit } = rig({ status: data.FIRST, fresh: false });
    const node = s.line();
    document.body.append(node);
    emit(data.UP);
    return lines(node.outerHTML);
  },
  "line-offline": () => line(data.DOWN),
  "line-offline-never": () => line({ ...data.DOWN, syncedAt: undefined }),
  bar: () => {
    const { status } = rig({ fresh: false });
    return lines(barOf(env(status), "便条", dotOf("tholos")).outerHTML);
  },
  "bar-unnamed": () => {
    const { status } = rig({ status: data.DOWN, fresh: false });
    return lines(barOf(env(status), "工坊", dotOf("stoa", "kiln"), false).outerHTML);
  },
  "bar-app": () => {
    const { status } = rig({ fresh: false });
    return lines(barOf(env(status), "布告栏", appDotOf({ icon: "a-sheet", color: "clay" }), false).outerHTML);
  },
  page: () => {
    const { status } = rig({ status: data.FIRST, fresh: false });
    return lines(pageOf(env(status), "便条", "tholos", h("p", {}, "……")).outerHTML);
  },
  "desk-visitor": () => deskButton(false),
  "desk-waiting": () => deskButton(true),
  "sheet-alone": () => {
    rig({ places: false }).status.open();
    return sheetHtml();
  },
  "sheet-visitor": () => {
    rig({ role: tOs("参观"), visiting: true }).status.open();
    return sheetHtml();
  },
  "sheet-waiting": () => {
    rig({ role: tOs("待准入"), visiting: true, waiting: true, about: "" }).status.open();
    return sheetHtml();
  },
  "sheet-coordinator": () => {
    rig({ role: tOs("协调者"), fresh: false }).status.open();
    return sheetHtml();
  },
  "sheet-offline": () => {
    rig({ status: { ...data.DOWN, pending: 2 }, role: tOs("参观"), visiting: true, fresh: false }).status.open();
    return sheetHtml();
  },
  "sheet-joining": () => {
    const { status } = rig({ role: tOs("参观"), visiting: true, fresh: false, apply: () => new Promise<void>(() => undefined) });
    status.open();
    (document.querySelector(".city-sheet-ok:not(.plain)") as HTMLButtonElement).click();
    return sheetHtml();
  },
  "sheet-join-failed": async () => {
    const { status } = rig({
      role: tOs("参观"),
      visiting: true,
      fresh: false,
      apply: async () => {
        throw new Error("无法连接到本城。这一步需要联网。");
      },
    });
    status.open();
    (document.querySelector(".city-sheet-ok:not(.plain)") as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(10);
    return sheetHtml();
  },
  "sheet-found": () => found("zu", data.FOUND),
  "sheet-not-found": () => found("火星城", [], true),
  "sheet-not-a-city": async () => {
    const { status } = rig({ role: tOs("居民"), fresh: false });
    status.open();
    const field = document.querySelector(".city-add input") as HTMLInputElement;
    field.value = "example.com";
    field.dispatchEvent(new Event("input"));
    (document.querySelector(".city-add") as HTMLFormElement).dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.advanceTimersByTimeAsync(10);
    return sheetHtml();
  },
};

const kept = (name: string): string => join(import.meta.dirname, "screens", `${name}.html`);

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`the city's screen ${name} is as kept`, async () => {
    const html = await draw();
    if (process.env.POL_SCREENS === "write") writeFileSync(kept(name), html);
    expect(html).toBe(readFileSync(kept(name), "utf8"));
  });
}
