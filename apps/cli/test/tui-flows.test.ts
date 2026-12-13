import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCliConfig } from "@pol/command/config-store";
import { expect, onTestFinished, test, vi } from "vitest";
import { client, record } from "../src/tui/client.ts";
import { formFor, inputFor, outputLines } from "../src/tui/forms.ts";
import { draw } from "../src/tui/render.ts";
import { width } from "../src/tui/screen.ts";
import { Session } from "../src/tui/session.ts";
import { TerminalTree } from "../src/tui/tree.ts";

function device() {
  const dir = mkdtempSync(join(tmpdir(), "pol-terminal-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const cli = client({ dir, local: true });
  const tree = new TerminalTree();
  onTestFinished(() => tree.dispose());
  const session = new Session(client({ dir, local: true }, tree), () => {});
  async function create(name: string) {
    const { data } = await cli.call(["identity", "create", "--no-submit-plc", "--name", name]);
    return String(data.did);
  }
  return { dir, cli, session, create };
}

async function visit(s: Session, label: string) {
  if (!s.inMenu) await s.key("tab");
  s.menu = s.menuLabels.indexOf(label);
  expect(s.menu, label).toBeGreaterThanOrEqual(0);
  await s.key("return");
}

async function select(s: Session, label: string) {
  s.current.selection = s.items.findIndex((item) => item.title.includes(label) || item.meta === label);
  expect(s.current.selection, label).toBeGreaterThanOrEqual(0);
  await s.key("return");
}

test("a draft opened under A cannot be written under B after an external switch", async () => {
  const { cli, session: s, create } = device();
  const b = await create("writer-b");
  await create("writer-a");
  await cli.call(["notes", "write", "--text", "For A"]);
  await s.start();
  await visit(s, "Notes");
  expect(s.items[0]?.title).toBe("For A");
  await s.key("n");
  await s.key("", "A draft");
  await cli.call(["identity", "unlock", "--did", b]);
  await s.key("return");
  expect((await cli.call(["notes", "list"])).data.notes).toEqual([]);
  expect(s.who).toBe("writer-b");
  expect(s.message).toMatch(/account changed/i);
  expect(s.prompt).toBeUndefined();
  expect(s.history).toHaveLength(0);
  expect(draw(s, 100, 22).join(" ")).not.toContain("For A");
}, 30000);

test("switching accounts in the TUI resets notes and changes the CLI identity", async () => {
  const { cli, session: s, create } = device();
  const a = await create("writer-a");
  await cli.call(["notes", "write", "--text", "Owned by A"]);
  await create("writer-b");
  await s.start();
  await visit(s, "Accounts");
  await select(s, "writer-a");
  expect(s.who).toBe("writer-a");
  expect(record((await cli.call(["identity", "whoami"])).data.active).did).toBe(a);
  await visit(s, "Notes");
  expect(s.items.map((i) => i.title)).toEqual(["Owned by A"]);
  await visit(s, "Accounts");
  await select(s, "writer-b");
  await visit(s, "Notes");
  expect(s.items).toEqual([]);
  await cli.call(["identity", "unlock", "--did", a]);
  await s.key("r");
  expect(s.who).toBe("writer-a");
  expect(s.items[0]?.title).toBe("Owned by A");
}, 30000);

test("a running terminal clears stale content on external account changes before the next action", async () => {
  const { cli, session: s, create } = device();
  const a = await create("writer-a");
  await create("writer-b");
  await s.start();
  const stop = s.observe();
  onTestFinished(stop);
  await visit(s, "Notes");
  await s.key("n");
  await s.key("", "Unfinished text");
  await cli.call(["identity", "unlock", "--did", a]);
  await vi.waitFor(
    () => {
      expect(s.who).toBe("writer-a");
      expect(s.pending).toBeUndefined();
    },
    { timeout: 8000 },
  );
  expect(s.prompt).toBeUndefined();
  expect(s.inMenu).toBe(true);
  expect(draw(s, 72, 19).join(" ")).not.toContain("Unfinished text");
  expect((await cli.call(["notes", "list"])).data.notes).toEqual([]);
}, 30000);

test("the terminal edits defaults through the same scoped config commands as MCP", async () => {
  const { session, dir } = device();
  await session.start();
  const invoke = vi.spyOn(session.cli, "call");
  await visit(session, "Settings");
  await select(session, "Local Mode");
  const configCalls = invoke.mock.calls.map(([args]) => args.slice(0, 2).join(" ")).filter((name) => name.startsWith("config "));
  expect(configCalls).toEqual(["config list", "config set"]);
  expect(readCliConfig(dir).local).toBe(true);
}, 30000);

test("Settings explains daemon startup without starting a process", async () => {
  const { session, dir } = device();
  await session.start();
  await visit(session, "Settings");
  await select(session, "Daemon");
  expect(readCliConfig(dir)).toMatchObject({ daemon: true });
  expect(session.items.find((row) => row.title === "Daemon Status")?.meta).toBe("Stopped");
  await select(session, "Daemon Status");
  const page = session.current.page;
  if (page.kind !== "detail") throw new Error("Expected daemon instructions");
  expect(page.lines.join(" ")).toContain("pol daemon start --local");
  expect(page.lines.join(" ")).toContain("--dir");
  for (const cols of [36, 80, 125]) {
    const screen = draw(session, cols, 18);
    expect(screen.every((line) => width(line) <= cols)).toBe(true);
  }
}, 30000);

test("Settings distinguishes the saved daemon preference from a shell override", async () => {
  vi.stubEnv("POL_DAEMON", "0");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const { session, dir } = device();
  await session.start();
  await visit(session, "Settings");
  await select(session, "Daemon");
  expect(readCliConfig(dir).daemon).toBe(true);
  expect(draw(session, 128, 25).join(" ")).toContain("toggle");
  expect(session.items.find((row) => row.title === "Daemon")?.meta).toBe("On · Env Off");
  await session.key("backspace");
  expect(readCliConfig(dir).daemon).toBeUndefined();
  expect(session.items.find((row) => row.title === "Daemon")?.meta).toBe("Default · Env Off");
}, 30000);

test("terminal defaults can be set, reopened and reset without changing a launch override", async () => {
  const { session: s, dir } = device();
  await s.start();
  await visit(s, "Settings");
  await select(s, "City");
  await s.key("", "did:web:example.invalid");
  await s.key("return");
  expect(readCliConfig(dir).city).toBe("did:web:example.invalid");
  expect(client({ dir }).label).toBe("did:web:example.invalid");
  expect(s.cli.label).toBe("did:web:example.invalid");
  await select(s, "Local Mode");
  expect(readCliConfig(dir).local).toBeDefined();
  expect(s.cli.local).toBe(true);
  s.current.selection = s.items.findIndex(({ title }) => title === "City");
  await s.key("backspace");
  expect(readCliConfig(dir).city).toBeUndefined();
  expect(client({ dir, city: "https://city.example" }).label).toBe("city.example");
}, 30000);

test("command help leads to an editable form, explicit confirmation and a real result", async () => {
  const { cli, session: s, create } = device();
  await create("writer-a");
  await s.start();
  await visit(s, "Commands");
  await select(s, "notes");
  await select(s, "pol notes write");
  await s.key("return");
  await s.key("return");
  await s.key("", "Hello 茶");
  await s.key("return");
  await s.key("x");
  expect(s.prompt?.kind).toBe("confirm");
  expect((await cli.call(["notes", "list"])).data.notes).toEqual([]);
  await s.key("escape");
  await s.key("x");
  await s.key("y");
  expect((await cli.call(["notes", "list"])).data.notes).toMatchObject([{ text: "Hello 茶" }]);
  expect(draw(s, 92, 22).join(" ")).toContain("written");
}, 30000);

test("Settings uses plugin declarations and keeps unrelated actions in Commands", async () => {
  const { session } = device();
  await session.start();
  await visit(session, "Settings");
  await select(session, "hall");
  expect(session.items.map(({ title }) => title)).toEqual(
    expect.arrayContaining(["pol hall addCity", "pol hall preferences", "pol hall setLanguage", "pol hall setTheme"]),
  );
  expect(session.items.map(({ title }) => title)).not.toContain("pol hall removeCity");
  await visit(session, "Settings");
  await select(session, "events");
  expect(session.items.map(({ title }) => title)).toContain("pol events setPref");
  expect(session.items.map(({ title }) => title)).not.toContain("pol events create");
  await visit(session, "Commands");
  await select(session, "events");
  expect(session.items.map(({ title }) => title)).toContain("pol events create");
});

test("Services restores editable values for each account without replaying keys", async () => {
  const { cli, session: s, create } = device();
  await create("writer-b");
  await create("writer-a");
  const setup = async (session: Session) => {
    await visit(session, "Settings");
    await select(session, "Services");
    await select(session, "configurePersonalAi");
    await session.key("return");
    expect(session.current.page.kind).toBe("form");
  };
  await s.start();
  await setup(s);
  const marker = "device-test-marker";
  for (const value of ["Local 茶", "https://provider.invalid/v1", "mock-model", marker]) {
    await s.key("return");
    await s.key("", value);
    expect(draw(s, 70, 18).join("")).not.toContain(marker);
    await s.key("return");
  }
  await s.key("return");
  for (const state of ["form", "review"]) {
    if (state === "review") await s.key("x");
    for (const [cols, rows] of [
      [36, 10],
      [60, 14],
      [70, 14],
      [80, 24],
      [150, 48],
    ] as const) {
      const frame = draw(s, cols, rows);
      expect(Math.max(...frame.map(width))).toBeLessThanOrEqual(cols);
      expect(frame.join("")).not.toContain(marker);
    }
  }
  await s.key("y");
  expect(s.message).toBe("");
  expect((await cli.call(["services", "status"])).data.personalAi).toMatchObject({ model: "mock-model", hasKey: true });
  const reopened = new Session(cli, () => {});
  await reopened.start();
  await setup(reopened);
  const values = () => {
    const page = reopened.current.page;
    if (page.kind !== "form") throw new Error("Expected a form");
    return inputFor(page.fields);
  };
  expect(values()).toEqual({ label: "Local 茶", baseUrl: "https://provider.invalid/v1", model: "mock-model", activate: true });
  await visit(reopened, "Accounts");
  await select(reopened, "writer-b");
  await setup(reopened);
  expect(JSON.stringify(reopened.current)).not.toContain("mock-model");
  await visit(reopened, "Accounts");
  await select(reopened, "writer-a");
  await setup(reopened);
  expect(values()).toMatchObject({ model: "mock-model" });
}, 30000);

test("a command form validates typed options and protects private input and output", () => {
  const form = formFor({
    app: "survey",
    name: "send",
    spec: {
      doc: "Publish a poll.",
      effect: "write",
      args: {
        type: "map",
        req: ["limit"],
        fields: {
          limit: { type: "integer" },
          open: { type: "boolean" },
          audience: { type: "string", enum: ["all", "members"] },
          labels: { type: "list" },
          data: { type: "map" },
          apiKey: { type: "string" },
        },
      },
    },
  });
  expect(() => inputFor(form.fields)).toThrow("limit");
  const set = (name: string, value: string) => {
    const field = form.fields.find((f) => f.name === name);
    if (field) field.value = value;
  };
  set("limit", "1.2");
  expect(() => inputFor(form.fields)).toThrow("whole number");
  set("limit", "10");
  set("open", "false");
  set("labels", "oops");
  expect(() => inputFor(form.fields)).toThrow("valid JSON");
  set("labels", '["A","B"]');
  set("data", '{"ok":true}');
  expect(inputFor(form.fields)).toEqual({ limit: 10, open: false, labels: ["A", "B"], data: { ok: true } });
  expect(form.fields.find((f) => f.name === "audience")?.choices).toEqual(["all", "members"]);
  set("apiKey", "private-marker");
  const shown = outputLines({ echo: "invalid private-marker", accessToken: "hidden", totalTokens: 42 }, form.fields).join("");
  expect(shown).not.toMatch(/private-marker|hidden/);
  expect(shown).toContain("42");
});

test("identity setup that returns a recovery key stays in the dedicated CLI", async () => {
  const { session: s } = device();
  await s.start();
  await visit(s, "Commands");
  await select(s, "identity");
  await select(s, "pol identity create");
  await s.key("return");
  expect(s.current.page).toMatchObject({ kind: "detail", title: "pol identity create" });
  expect(s.prompt).toBeUndefined();
  expect(s.who).toBe("");
}, 30000);
