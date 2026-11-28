// @vitest-environment happy-dom
//
// The row ui-notes on dsh's registry under the layout's frame (src/index.ts):
// it registers 日志 at /notes and the page for an address that leads nowhere
// in `main`; 日志 reads the store it is given and writes to it, keeps what was
// typed while the person is on another page, and the page for an address
// that leads nowhere is drawn where nothing answers. When the row unloads,
// both are gone, and so is the address.

import { ProjectionService } from "@pol/device";
import * as locale from "@pol/locale";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { Context, Service } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as row from "../src/index.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";

let root: Context;
afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
  history.replaceState(null, "", "/");
});

interface Kept {
  readonly cid: { toString(): string };
  readonly header: { type: string; by: string; to: string; key: string; at: string };
  readonly body: { text: string };
  readonly pending: boolean;
}

/** The store as far as 日志 asks it: what was written is kept and listed as waiting, and projections are notified. */
class StandInStore extends Service {
  readonly kept: Kept[] = [];
  queries = 0;
  constructor(ctx: Context) {
    super(ctx, "store");
  }
  async query(): Promise<Kept[]> {
    this.queries++;
    return [...this.kept];
  }
  refused(): [] {
    return [];
  }
  async bodyOf(): Promise<undefined> {
    return undefined;
  }
  async write(input: { type: string; key: string; to: string; body: { text: string } }): Promise<void> {
    const header = { type: input.type, by: ME, to: input.to, key: input.key, at: String(Date.now()) };
    const id = `cid-${this.kept.length + 1}`;
    this.kept.push({ cid: { toString: () => id }, header, body: input.body, pending: true });
    this.ctx.emit("store/batch", [header as never]);
  }
}

class StandInKeys extends Service {
  constructor(ctx: Context) {
    super(ctx, "keys");
  }
  did(): string {
    return ME;
  }
}

class StandInIdentity extends Service {
  constructor(ctx: Context) {
    super(ctx, "uiIdentity");
  }
}

async function start() {
  root = new Context();
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root, { city: CITY, label: "测试城" });
  await root.plugin(StandInStore);
  await root.plugin(ProjectionService);
  await root.plugin(StandInKeys);
  await root.plugin(StandInIdentity);
  const fiber = root.plugin(row);
  await fiber;
  return { frame, fiber, store: root.store as unknown as StandInStore };
}

const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;

test("日志 is drawn at /notes from the store, writes to it, and keeps what was typed while the person is elsewhere", async () => {
  const { frame, store } = await start();
  root.layout.go("/notes");
  const { box } = frame;
  await vi.waitFor(() => expect(box.querySelector(".v2page h1")?.textContent).toBe("日志"));
  expect(box.querySelector(".v2page > .city-line")).not.toBeNull();
  await vi.waitFor(() => expect(box.querySelector(".body > p.muted:last-child")?.textContent).toBe("暂无记录"));

  const area = box.querySelector("textarea") as HTMLTextAreaElement;
  setValue?.call(area, "写了一半");
  area.dispatchEvent(new Event("input", { bubbles: true }));
  root.layout.go("/nowhere");
  await vi.waitFor(() => expect(box.querySelector(".v2page h1")?.textContent).toBe("找不到这个页面"));
  root.layout.go("/notes");
  await vi.waitFor(() => expect((box.querySelector("textarea") as HTMLTextAreaElement | null)?.value).toBe("写了一半"));

  (box.querySelector(".acts button") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector(".records li div")?.textContent).toBe("写了一半"));
  expect(box.querySelector(".records .unsent")).not.toBeNull();
  expect((box.querySelector("textarea") as HTMLTextAreaElement).value).toBe("");
  expect(store.kept.map((k) => [k.header.type, k.header.to, k.body.text])).toEqual([["pol/note", CITY, "写了一半"]]);
});

test("unloaded, the row's pages, its address and its watch are gone", async () => {
  const { frame, fiber, store } = await start();
  const keys = (): (string | undefined)[] => root.slots.entriesOfSlot("main").map((entry) => entry.options.key);
  expect(keys()).toEqual(expect.arrayContaining(["shell.notes", "shell.missing"]));
  root.layout.go("/notes");
  expect(root.layout.panelInfo.getSnapshot().activePanelId).toBe("shell.notes");
  await vi.waitFor(() => expect(frame.box.querySelector(".v2page")).not.toBeNull());

  await fiber.dispose();
  expect(keys()).not.toContain("shell.notes");
  expect(keys()).not.toContain("shell.missing");
  expect(root.layout.panelInfo.getSnapshot()).toMatchObject({ activePanelId: null, missing: { kind: "none" } });
  await vi.waitFor(() => expect(frame.box.querySelector(".v2page")).toBeNull());
  const queriesAfter = store.queries;
  await store.write({ type: "pol/note", key: "after", to: CITY, body: { text: "卸载后" } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(store.queries).toBe(queriesAfter);
});
