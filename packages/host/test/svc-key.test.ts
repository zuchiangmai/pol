// The city's own keys (svc-kit.ts cityKeys) and the "svc/key" event: a
// service follows a key another plugin wrote for it, only its own, and stops
// following once its plugin is unloaded.

import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test } from "vitest";
import { cityKeys, followKey, KeyState } from "../src/plugins/svc-kit.ts";

let dir: string;
let root: Context;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-svc-key-"));
  root = new Context();
});

afterEach(async () => {
  await root.fiber.dispose();
  rmSync(dir, { recursive: true, force: true });
});

test("a service follows the key another plugin writes for it, and stops once unloaded", async () => {
  const store = cityKeys(dir, "did:zu:cccccccccccccccccccccccc");
  const keys = new KeyState(undefined);
  const fiber = await root.plugin({ name: "follower", apply: (ctx: Context) => followKey(ctx, "ai", keys, store) });
  expect(keys.get()).toEqual({ key: "missing", at: 0, from: "", probed: 0 });

  store.write("stt", "sk-other");
  root.emit("svc/key", "stt");
  expect(keys.key).toBeUndefined();

  store.write("ai", "sk-city");
  root.emit("svc/key", "ai");
  expect(keys.key).toBe("sk-city");
  expect(keys.get()).toEqual({ key: "unknown", at: 0, from: "city", probed: 0 });
  expect(statSync(join(dir, "svc-keys", "did_zu_cccccccccccccccccccccccc.json")).mode & 0o777).toBe(0o600);

  await fiber.dispose();
  store.write("ai", "sk-later");
  root.emit("svc/key", "ai");
  expect(keys.key).toBe("sk-city");
});
