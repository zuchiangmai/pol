import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { client } from "../src/tui/client.ts";
import { draw } from "../src/tui/render.ts";
import { Session } from "../src/tui/session.ts";
import { TerminalTree, terminalPage } from "../src/tui/tree.ts";

let dir: string;
let tree: TerminalTree;
let session: Session;
let stop: (() => void) | undefined;
const redraw = vi.fn();
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-tui-tree-"));
  tree = new TerminalTree();
  session = new Session(client({ dir, local: true }, tree), redraw);
  await session.start();
  stop = session.observe();
}, 30000);
afterEach(async () => {
  stop?.();
  session.cancel();
  await tree.dispose();
  rmSync(dir, { recursive: true, force: true });
});

test("a replacement listing can change commands without a version bump and closes stale forms", async () => {
  const pages = tree.runtime?.app.ctx.tuiPages;
  if (!pages) throw new Error("Missing terminal pages");
  const entry = {
    app: "ledger",
    group: "market",
    title: "Ledger",
    summary: "Count",
    commands: { add: { effect: "write", args: { type: "map" }, doc: "Add", confirm: true } },
    installed: { id: "ledger-id", version: "1.0.0", listing: "first" },
    tools: [],
  } as const;
  await pages.sync([entry]);
  const page = () => tree.pages.find((item) => item.appId === entry.installed.id);
  const original = page();
  await pages.sync([structuredClone(entry)]);
  expect(page()).toBe(original);
  session.menu = session.menuLabels.indexOf("+ Ledger");
  await session.key("return");
  expect(session.items.map((item) => item.title)).toContain("pol ledger add");
  await session.key("return");
  expect(session.inMenu).toBe(false);
  await pages.sync([{ ...entry, installed: { ...entry.installed, listing: "second" }, commands: { move: entry.commands.add } }]);
  expect(page()).not.toBe(original);
  expect(session.inMenu).toBe(true);
  expect(session.prompt).toBeUndefined();
  session.menu = session.menuLabels.indexOf("+ Ledger");
  await session.key("return");
  expect(session.items.map((item) => item.title)).toEqual(["pol ledger move"]);
  await pages.sync([]);
  expect(page()).toBeUndefined();
});

test("one live Cordis tree serves the terminal, plugins, commands and reloads", async () => {
  const runtime = tree.runtime;
  if (!runtime) throw new Error(session.message || "Missing terminal tree");
  const ctx = runtime.app.ctx;
  expect(ctx.tuiPages.pages.getSnapshot().map((p) => p.id)).toEqual(expect.arrayContaining(["Today", "Events", "Workshop", "Settings"]));
  const run = vi.spyOn(ctx.cliRunner, "runCommand");
  const schemas = vi.spyOn(ctx.commands, "schemas");
  session.menu = session.menuLabels.indexOf("Accounts");
  const extra = ctx.use(
    terminalPage({
      id: "Sky",
      title: "Sky View",
      order: 15,
      load: async ({ get }) => {
        const result = await get(["identity", "whoami", "--local"]);
        return { kind: "detail", title: "Sky", lines: [result.data.active ? "Account" : "Guest"] };
      },
    }),
  );
  await extra;
  expect(session.menuLabels[session.menu]).toBe("Accounts");
  expect(session.menuLabels[1]).toBe("Sky View");
  session.menu = 1;
  await session.key("return");
  expect(session.current.page).toMatchObject({ kind: "detail", title: "Sky", lines: ["Guest"] });
  expect(run).toHaveBeenCalled();
  await extra.dispose();
  expect(session.inMenu).toBe(true);
  expect(session.menuLabels).not.toContain("Sky View");
  expect(session.current.page.title).not.toBe("Sky");
  session.menu = session.menuLabels.indexOf("Commands");
  await session.key("return");
  expect(schemas).toHaveBeenCalled();
  await session.key("escape");
  await session.key("r");
  expect(tree.runtime).toBe(runtime);
  expect(session.menuLabels[session.menu]).toBe("Commands");
}, 30000);

test("a roster reload keeps the menu choice made while it was in flight", async () => {
  const runtime = tree.runtime;
  if (!runtime) throw new Error("Missing terminal tree");
  const original = runtime.schemas.bind(runtime);
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  const schemas = vi.spyOn(runtime, "schemas").mockImplementationOnce(async () => {
    await delayed;
    return original();
  });
  try {
    session.menu = session.menuLabels.indexOf("Sign In");
    writeFileSync(join(dir, "cli-apps.json"), "{}");
    await vi.waitFor(() => expect(schemas).toHaveBeenCalled(), { timeout: 5000 });
    await session.key("up");
    expect(session.menuLabels[session.menu]).toBe("Accounts");
    redraw.mockClear();
  } finally {
    release();
  }
  await vi.waitFor(() => expect(redraw).toHaveBeenCalled(), { timeout: 5000 });
  expect(session.menuLabels[session.menu]).toBe("Accounts");
}, 30000);

test("a page owns its shortcut, help text and open search prompt", async () => {
  const ctx = tree.runtime?.app.ctx;
  if (!ctx) throw new Error("Missing terminal tree");
  const run = vi.fn();
  const page = ctx.use(
    terminalPage({
      id: "Sunrise",
      order: 80,
      shortcut: { key: "g", help: "Check sunrise", hint: () => "sunrise", run },
      load: () => ({ kind: "list", title: "Sunrise", items: [] }),
    }),
  );
  await page;
  session.menu = session.menuLabels.indexOf("Sunrise");
  await session.key("return");
  await session.key("g");
  expect(run).toHaveBeenCalledOnce();
  await session.key("?");
  expect(draw(session, 110, 32).join(" ")).toContain("Check sunrise");
  await session.key("escape");
  await session.key("/");
  await session.key("", "Unfinished search");
  expect(session.prompt).toMatchObject({ kind: "filter", input: "Unfinished search" });
  await page.dispose();
  expect(session.prompt).toBeUndefined();
  expect(session.inMenu).toBe(true);
  await session.key("?");
  expect(draw(session, 110, 32).join(" ")).not.toContain("Check sunrise");
}, 30000);

test("changing the device closes the old runtime before dispatch and shutdown waits for work", async () => {
  const runtime = tree.runtime;
  if (!runtime) throw new Error("Missing terminal tree");
  const close = vi.spyOn(runtime, "dispose");
  const next = { dir: join(dir, "another-device"), local: true };
  const result = await tree.run(next, undefined, async (current) => {
    expect(close).toHaveBeenCalledOnce();
    expect(current).not.toBe(runtime);
    return current.dataDir;
  });
  expect(result).toBe(next.dir);
  const second = tree.runtime;
  if (!second) throw new Error("Missing replacement tree");
  const lastClose = vi.spyOn(second, "dispose");
  await tree.dispose();
  expect(lastClose).toHaveBeenCalledOnce();
  await expect(tree.run(next, undefined, async () => {})).rejects.toThrow("Terminal closed.");
  expect(tree.runtime).toBeUndefined();
}, 30000);

test("unloading a pending page cancels its work before a replacement opens", async () => {
  const ctx = tree.runtime?.app.ctx;
  if (!ctx) throw new Error("Missing terminal tree");
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  let pending: AbortSignal | undefined;
  const old = ctx.use(
    terminalPage({
      id: "Sky",
      order: 15,
      load: async ({ signal }) => {
        pending = signal;
        await delayed;
        return { kind: "detail", title: "Old", lines: ["Old content"] };
      },
    }),
  );
  await old;
  session.menu = session.menuLabels.indexOf("Sky");
  const loading = session.key("return");
  await vi.waitFor(() => expect(pending).toBeDefined());
  await old.dispose();
  expect(pending?.aborted).toBe(true);
  const replacement = ctx.use(
    terminalPage({ id: "Sky", order: 15, load: () => ({ kind: "detail", title: "New", lines: ["New content"] }) }),
  );
  await replacement;
  expect(session.menuLabels.filter((name) => name === "Sky")).toHaveLength(1);
  session.menu = session.menuLabels.indexOf("Sky");
  await session.key("return");
  release();
  await loading;
  expect(session.current.page.title).toBe("New");
  await replacement.dispose();
}, 30000);

test("concurrent tuiPages.sync calls serialize cleanly without duplicate page errors or orphaned fibers", async () => {
  const pages = tree.runtime?.app.ctx.tuiPages;
  if (!pages) throw new Error("Missing terminal pages");
  const makeEntry = (listing: string, command: string) => ({
    app: "ledger",
    group: "market" as const,
    title: "Ledger",
    summary: "Ledger summary",
    commands: { [command]: { doc: "Run", effect: "read" as const, args: { type: "map" as const } } },
    installed: { id: "dfbmtmog3yrdofxtudb6tcyzyx", version: "1.0.0", listing },
    tools: [],
  });
  await Promise.all([pages.sync([makeEntry("cid-v1", "one")]), pages.sync([makeEntry("cid-v2", "two")])]);
  const matching = pages.pages.getSnapshot().filter((page) => page.id === "app:dfbmtmog3yrdofxtudb6tcyzyx");
  expect(matching).toHaveLength(1);
  session.menu = session.menuLabels.indexOf("+ Ledger");
  await session.key("return");
  expect(session.items.map((item) => item.title)).toEqual(["pol ledger two"]);
  await pages.sync([]);
  expect(pages.pages.getSnapshot().filter((page) => page.id === "app:dfbmtmog3yrdofxtudb6tcyzyx")).toHaveLength(0);
}, 30000);

test("pressing escape or left while a nested item open is pending cancels the open without popping parent history", async () => {
  const ctx = tree.runtime?.app.ctx;
  if (!ctx) throw new Error("Missing terminal tree");
  let started!: () => void;
  let release!: () => void;
  const resetGate = () => {
    const waitStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { waitStarted, gate };
  };
  let current = resetGate();
  const pageFiber = ctx.use(
    terminalPage({
      id: "Explorer",
      order: 15,
      load: () => ({
        kind: "list",
        title: "Level 1 Root",
        items: [
          {
            title: "Enter Level 2",
            meta: "folder",
            open: async () => ({
              kind: "list",
              title: "Level 2 Folder",
              items: [
                {
                  title: "Slow Level 3 Detail",
                  meta: "detail",
                  open: async (signal) => {
                    started();
                    await current.gate;
                    signal.throwIfAborted();
                    return { kind: "detail", title: "Level 3 Detail", lines: ["Loaded"] };
                  },
                },
              ],
            }),
          },
        ],
      }),
    }),
  );
  await pageFiber;
  session.menu = session.menuLabels.indexOf("Explorer");
  await session.key("return");
  expect(session.current.page.title).toBe("Level 1 Root");
  await session.key("return");
  expect(session.current.page.title).toBe("Level 2 Folder");
  expect(session.history).toHaveLength(1);

  for (const cancelKey of ["escape", "left"] as const) {
    current = resetGate();
    const opening = session.key("return");
    await current.waitStarted;
    expect(session.pending).toBeDefined();
    await session.key(cancelKey);
    release();
    await opening;
    expect(session.inMenu).toBe(false);
    expect(session.current.page.title).toBe("Level 2 Folder");
    expect(session.history).toHaveLength(1);
  }
  await pageFiber.dispose();
}, 30000);

test("TerminalTree.subscribe notifies all active subscribers and isolates unsubscription", async () => {
  const callsA = vi.fn();
  const callsB = vi.fn();
  const unsubA = tree.subscribe(callsA);
  const unsubB = tree.subscribe(callsB);
  const ctx = tree.runtime?.app.ctx;
  if (!ctx) throw new Error("Missing terminal tree");
  const extra = ctx.use(
    terminalPage({
      id: "Extra",
      order: 25,
      load: () => ({ kind: "detail", title: "Extra", lines: [] }),
    }),
  );
  await extra;
  await extra.dispose();
  expect(callsA).toHaveBeenCalled();
  expect(callsB).toHaveBeenCalled();

  callsA.mockClear();
  callsB.mockClear();
  unsubA();
  const second = ctx.use(
    terminalPage({
      id: "ExtraTwo",
      order: 26,
      load: () => ({ kind: "detail", title: "ExtraTwo", lines: [] }),
    }),
  );
  await second;
  await second.dispose();
  expect(callsA).not.toHaveBeenCalled();
  expect(callsB).toHaveBeenCalled();
  unsubB();
}, 30000);
