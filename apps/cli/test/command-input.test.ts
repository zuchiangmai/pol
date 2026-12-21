import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { runCommandCli } from "../src/command.ts";
import { client } from "../src/tui/client.ts";
import { formFor, inputFor } from "../src/tui/forms.ts";
import { Session } from "../src/tui/session.ts";

function device() {
  const dir = mkdtempSync(join(tmpdir(), "pol-flags-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function preflight(...args: string[]) {
  let out = "";
  const code = await runCommandCli([...args, "--dry-run", "--json", "--dir", device(), "--local"], {
    stdout: (line) => {
      out += line;
    },
    stderr: (line) => {
      throw new Error(line);
    },
  });
  return { code, ...JSON.parse(out) };
}

test("global options and plugin options with the same spelling remain independent", async () => {
  expect(await preflight("hall", "switch", "--city", "demo")).toMatchObject({ code: 0, data: { args: { city: "demo" } } });
  const city = ["--city", "https://example.invalid"];
  expect(await preflight("hall", "switch", ...city, "--arg-city", "next")).toMatchObject({ code: 0, data: { args: { city: "next" } } });
  expect(await preflight("hall", "switch", ...city, "--input", '{"city":"other"}')).toMatchObject({
    code: 0,
    data: { args: { city: "other" } },
  });
  expect(await preflight("hall", "switch", ...city)).toMatchObject({ ok: false });
  expect((await preflight("identity", "create", "--name", "Test", ...city)).data.args).not.toHaveProperty("city");
  expect(await preflight("local", "history", "--arg-dir", "out")).toMatchObject({ code: 0, data: { args: { dir: "out" } } });
  expect(await preflight("events", "saveRules", "--live", "false")).toMatchObject({
    ok: false,
    error: { messageKey: expect.stringContaining("event") },
  });
  expect(await preflight("events", "saveRules", "--event", "reading", "--live", "false")).toMatchObject({
    code: 0,
    data: { args: { event: "reading", live: false } },
  });
  expect(await preflight("events", "list", "--cursor", "opaque-token", "--max-items", "2")).toMatchObject({
    code: 0,
    data: { args: { cursor: "opaque-token" } },
  });
  expect((await preflight("events", "list", "--cursor", "2", "--max-items", "2")).data.args).not.toHaveProperty("cursor");
  expect(await preflight("events", "list", "--arg-cursor", "2", "--max-items", "2")).toMatchObject({
    code: 0,
    data: { args: { cursor: "2" } },
  });
});

test("TUI byte inputs accept local files before passing JSON to the CLI", () => {
  const file = join(device(), "payload");
  writeFileSync(file, new Uint8Array([1, 2, 3]));
  const field = { name: "data", hint: "", required: true, masked: false, choices: [] };
  expect(inputFor([{ ...field, type: "bytes", value: `@${file}` }])).toEqual({ data: "AQID" });
  expect(inputFor([{ ...field, type: "bytes", value: "AQID" }])).toEqual({ data: "AQID" });
  expect(() => inputFor([{ ...field, type: "bytes", value: `@${file}.missing` }])).toThrow("file not found");
});

test("TUI writes send the file reviewed at confirmation and read it again after cancellation", async () => {
  const dir = device();
  const file = join(dir, "attachment");
  const form = formFor({
    app: "example",
    name: "attach",
    spec: { doc: "Attach data.", effect: "write", args: { type: "map", fields: { data: { type: "bytes" } } } },
  });
  for (const field of form.fields) field.value = `@${file}`;
  const sent: string[][] = [];
  const session = new Session(
    {
      ...client({ local: true, dir }),
      async call(args) {
        sent.push(args);
        return { data: {}, status: "" };
      },
    },
    () => {},
  );
  session.current.page = form;
  session.inMenu = false;
  writeFileSync(file, "draft");
  await session.key("x");
  await session.key("escape");
  writeFileSync(file, "reviewed");
  await session.key("x");
  expect(sent).toEqual([]);
  writeFileSync(file, "later");
  await session.key("y");
  expect(sent).toEqual([["example", "attach", "--input", JSON.stringify({ data: Buffer.from("reviewed").toString("base64url") })]]);
});

test("plugin argument aliases work alongside global preview and response controls", async () => {
  expect(
    await preflight(
      "curate",
      "setFormOpen",
      "--scope",
      "event-feedback",
      "--target",
      "example",
      "--arg-fields",
      "[]",
      "--fields",
      "ok",
      "--open",
      "true",
    ),
  ).toMatchObject({
    dryRun: true,
    data: { args: { fields: [] } },
  });
  expect(
    await preflight("demos", "dispatch", "--idempotency-key", "client", "--arg-idempotency-key", "task", "--ask", "hello"),
  ).toMatchObject({
    dryRun: true,
    data: { args: { idempotencyKey: "task" } },
  });
  expect(await preflight("demos", "deleteMemory", "--arg-dry-run", "false", "--id", "item")).toMatchObject({
    dryRun: true,
    data: { args: { dryRun: false } },
  });
});

test("command help distinguishes runtime flags and previews from live access checks", async () => {
  for (const [app, cmd, flag] of [
    ["hall", "switch", "--arg-city"],
    ["local", "history", "--arg-dir"],
    ["demos", "dispatch", "--arg-idempotency-key"],
    ["demos", "deleteMemory", "--arg-dry-run"],
    ["curate", "setFormOpen", "--arg-fields"],
  ]) {
    const output: string[] = [];
    expect(
      await runCommandCli([app ?? "", cmd ?? "", "--help", "--dir", device()], {
        stdout: (line) => output.push(line),
        stderr: (line) => output.push(line),
      }),
    ).toBe(0);
    const help = output.join("");
    expect(help).toContain(flag);
    expect(help).toContain(`pol ${app} ${cmd} `);
    expect(help).toContain("Examples:");
    expect(help).toContain("--dry-run");
  }
});

test("plugin JSON value flags preserve numbers and objects during preflight", async () => {
  expect(await preflight("local", "place", "--lat", "1.25", "--lng", "-2.5")).toMatchObject({
    dryRun: true,
    data: { args: { lat: 1.25, lng: -2.5 } },
  });
});
