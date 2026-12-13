import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { runMcpCli } from "../src/mcp.ts";
import { client } from "../src/tui/client.ts";
import { loadPage } from "../src/tui/pages.ts";
import { draw } from "../src/tui/render.ts";
import { Session } from "../src/tui/session.ts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-appearance-"));
  vi.stubEnv("XDG_DATA_HOME", dir);
  vi.stubEnv("NO_COLOR", undefined);
  vi.stubEnv("POL_CITY", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function mcp(name: string, args: Record<string, unknown> = {}) {
  const input = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  const stdout = new PassThrough();
  const code = await runMcpCli(["--dir", dir, "--local", "--apps", "hall"], { stdin: Readable.from([`${input}\n`]), stdout });
  expect(code).toBe(0);
  const reply: unknown = JSON.parse(stdout.read().toString());
  return reply;
}

test("Hall preferences travel between CLI, MCP and TUI in the selected device directory", async () => {
  const open = () => client({ dir, local: true });
  const initial = { target: "terminal", languageUse: "dates", language: "auto", theme: "default", storage: "unavailable" };
  expect((await open().call(["hall", "preferences"])).data).toMatchObject(initial);
  const first = (await open().call(["hall", "preferences", "--limit", "1"])).data;
  expect(first).toMatchObject({ ...initial, themes: ["default"], nextCursor: expect.any(String) });
  const last = await mcp("hall.preferences", { cursor: first.nextCursor, limit: 1 });
  expect(last).toMatchObject({ result: { structuredContent: { ok: true, data: { ...initial, themes: ["mono"] } } } });
  expect(last).not.toHaveProperty("result.structuredContent.data.nextCursor");
  expect(await open().call(["hall", "setLanguage", "--language", "fr"])).toMatchObject({ data: { language: "fr" } });
  expect(await mcp("hall.setTheme", { theme: "mono" })).toMatchObject({
    result: { structuredContent: { ok: true, data: { language: "fr", theme: "mono" } } },
  });
  expect(statSync(join(dir, "terminal.json")).mode & 0o777).toBe(0o600);
  const reopened = open();
  expect((await reopened.call(["hall", "preferences"])).data).toMatchObject({ ...initial, language: "fr", theme: "mono" });
  const now = Date.UTC(2026, 0, 2, 12);
  const today = await loadPage(
    { ...reopened, call: async () => ({ data: { from: now }, status: "" }) },
    "Today",
    new AbortController().signal,
  );
  expect(today).toMatchObject({ info: new Date(now).toLocaleString("fr", { month: "short", day: "numeric", year: "numeric" }) });
  const colors = (session: Session) => draw(session, 108, 32).join("\n");
  expect(colors(new Session(reopened, () => {}))).not.toContain("38;2;");
  const other = client({ dir: join(dir, "other"), local: true });
  expect((await other.call(["hall", "preferences"])).data).toMatchObject(initial);
  await reopened.call(["hall", "setTheme", "--theme", "default"]);
  await reopened.call(["hall", "setLanguage", "--language", "auto"]);
  expect(colors(new Session(open(), () => {}))).toContain("38;2;");
  expect(await mcp("hall.preferences")).toMatchObject({ result: { structuredContent: { ok: true, data: initial } } });
}, 25_000);

test("an open TUI refreshes formatted dates and color without discarding input", async () => {
  const cli = client({ dir, local: true });
  const now = Date.UTC(2026, 0, 2, 12);
  const session = new Session(cli, () => {});
  session.current.page = await loadPage(
    { ...cli, call: async () => ({ data: { from: now, events: [{ title: "Test", start: now }] }, status: "" }) },
    "Today",
    new AbortController().signal,
  );
  session.prompt = { kind: "filter", input: "Test" };
  const stop = session.observe();
  try {
    await cli.call(["hall", "setLanguage", "--language", "fr"]);
    await cli.call(["hall", "setTheme", "--theme", "mono"]);
    await vi.waitFor(
      () => {
        expect(session.cli.device?.appearance).toEqual({ language: "fr", theme: "mono" });
        expect(session.current.page).toMatchObject({
          info: new Date(now).toLocaleString("fr", { month: "short", day: "numeric", year: "numeric" }),
        });
        expect(session.items[0]?.meta).toContain("janv.");
        expect(draw(session, 108, 32).join("\n")).not.toContain("38;2;");
        expect(session.prompt).toEqual({ kind: "filter", input: "Test" });
      },
      { timeout: 3000 },
    );
  } finally {
    stop();
  }
}, 25_000);

test("malformed terminal preferences stop loading with a safe diagnostic", () => {
  writeFileSync(join(dir, "terminal.json"), "invalid example input");
  expect(() => client({ dir, local: true })).toThrow("Malformed JSON in terminal.json.");
});

test("invalid values and browser-only operations do not claim success on a terminal", async () => {
  for (const [name, args, code] of [
    ["hall.setLanguage", { language: "x-unknown" }, "invalid"],
    ["hall.setTheme", { theme: "pol.pages" }, "invalid"],
    ["hall.setDeveloperMode", { on: true }, "unavailable"],
    ["hall.keepStorage", {}, "unavailable"],
  ] as const) {
    expect(await mcp(name, args)).toMatchObject({ result: { structuredContent: { ok: false, error: { code } } } });
  }
}, 25_000);
