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
