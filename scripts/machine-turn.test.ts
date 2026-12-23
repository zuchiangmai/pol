import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { inTurn } from "./machine-turn.ts";

let dir = "";
let file = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-machine-turn-"));
  file = join(dir, "turn.sqlite");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("a run that fails gives its turn to the next one", async () => {
  await expect(inTurn(file, "first", () => Promise.reject(new Error("no")))).rejects.toThrow("no");
  expect(await inTurn(file, "second", async () => "ran")).toBe("ran");
});

test("a run that is killed gives its turn to the next one", async () => {
  const module = JSON.stringify(join(import.meta.dirname, "machine-turn.ts"));
  const code = `import(${module}).then((m) => m.inTurn(${JSON.stringify(file)}, "held", () => new Promise(() => { console.log("held"); setInterval(() => {}, 1000); })))`;
  const holder = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "ignore"] });
  await once(holder.stdout, "data");
  let ran = false;
  const next = inTurn(file, "next", async () => {
    ran = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(ran).toBe(false);
  holder.kill("SIGKILL");
  await next;
  expect(ran).toBe(true);
}, 30_000);

test("a run that waits longer than the limit starts anyway", async () => {
  let release = (): void => {};
  const held = inTurn(file, "held", () => new Promise<void>((resolve) => (release = resolve)));
  expect(await inTurn(file, "late", async () => "ran", 300)).toBe("ran");
  release();
  await held;
});
