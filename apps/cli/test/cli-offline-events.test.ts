import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { runCommandCli } from "../src/command.ts";

test("offline events without a configured city are readable on the next CLI invocation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-offline-events-"));
  vi.stubEnv("POL_CITY", undefined);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  const run = async (...args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCommandCli([...args, "--dir", dir, "--local", "--json", "--no-daemon"], {
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      isTTY: false,
    });
    expect(code, err.join(" ")).toBe(0);
    const result: unknown = JSON.parse(out.join(""));
    expect(result).toMatchObject({ ok: true });
    return result;
  };

  await run("identity", "create", "--no-submit-plc");
  const created = await run("events", "create", "--title", "Trial", "--start", "2000000000000");
  const data = created && typeof created === "object" && "data" in created ? created.data : undefined;
  if (!data || typeof data !== "object" || !("id" in data) || typeof data.id !== "string") throw new Error("Missing event ID");
  const id = data.id;
  expect(await run("events", "list", "--tab", "mine")).toMatchObject({ data: { total: 1, items: [{ id, title: "Trial" }] } });
  expect(await run("events", "show", "--event", id)).toMatchObject({ data: { id } });
  expect(await run("events", "list", "--city", "did:zu:city")).toMatchObject({ data: { total: 0 } });
}, 30_000);
