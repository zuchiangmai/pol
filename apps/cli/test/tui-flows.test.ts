import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCliConfig } from "@pol/command/config-store";
import { expect, onTestFinished, test, vi } from "vitest";
import { client, record } from "../src/tui/client.ts";
import { draw } from "../src/tui/render.ts";
import { Session } from "../src/tui/session.ts";

function device() {
  const dir = mkdtempSync(join(tmpdir(), "pol-terminal-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const cli = client({ dir, local: true });
  const session = new Session(cli, () => {});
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
