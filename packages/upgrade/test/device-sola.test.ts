// A coordinator's Social Layer settings on their own device, with no host
// (local first, zumind 0143): the rule V0.2 counted is signed again by them;
// the grant waits, since it counts only from someone who is a coordinator or
// curator when signing it (zumind 0152) and the city has not given them the
// office back yet (device-office.test.ts goes on from there). A setting is
// the newest word at its path, so a V0.2 one is never signed over one made in
// V0.3, theirs or another person's, however often the upgrade runs again.

import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot } from "@pol/boot";
import { profiles } from "@pol/cli";
import { deviceModules } from "@pol/bundle-device/modules";
import { type RecordClient } from "@pol/device";
import { createGenesis, randomRotationSecret, randomSecretKey, rotationKey, secretKeySigner, submitOperation } from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, expect, test } from "vitest";
import { continueAs, type UpgradeService } from "../src/device.ts";
import { solaCity } from "./sola-city.ts";

const apps: App[] = [];
let dir: string;

afterEach(async () => {
  for (const app of apps.reverse()) await app.dispose();
  apps.length = 0;
  rmSync(dir, { recursive: true, force: true });
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

const HOST_ROWS = ["http", "did", "auth", "records", "sync", "blobs", "cities", "svc", "garden"];

test("a coordinator's rule comes over signed by them, their grant waits for the office; a setting made in V0.3 is never signed over", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-upgrade-device-sola-"));
  const made = await solaCity();
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  const directory = `http://127.0.0.1:${dirPort}`;
  apps.push(
    await boot(profiles.dev, [
      {
        source: "test",
        patches: [
          { op: "config", id: "log", config: { level: 0 } },
          { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1", file: join(dir, "directory.jsonl") } },
          ...HOST_ROWS.map((id) => ({ op: "disabled" as const, id, disabled: true })),
        ],
      },
    ]),
  );
  const { did: city, op } = await createGenesis({
    rotation: rotationKey("p256", randomRotationSecret("p256")),
    zuKeys: [secretKeySigner(randomSecretKey()).pub],
    services: { pol: { type: "city", endpoint: `http://127.0.0.1:${hostPort}` } },
  });
  await submitOperation(directory, city, op);

  const phone = await boot(
    profiles.device,
    [
      {
        source: "test",
        patches: [
          { op: "config", id: "log", config: { level: 0 } },
          ...["host", "confirm", "app-push", "app-workshop", "app-services", "app-passport", "garden"].map((id) => ({
            op: "disabled" as const,
            id,
            disabled: true,
          })),
          {
            op: "config",
            id: "link",
            config: { origin: `http://127.0.0.1:${hostPort}`, deadlineMs: 300, downAfterMs: 300, retryBaseMs: 50, retryMaxMs: 200 },
          },
          { op: "config", id: "store", config: { directory, dev: true, keep: "memory", name: "phone" } },
          { op: "config", id: "city", config: { city, label: "本城" } },
          { op: "config", id: "upgrade", config: { v02City: made.city } },
        ],
      },
    ],
    { modules: { ...deviceModules, "@pol/upgrade/device": () => import("../src/device.ts") } },
  );
  apps.push(phone);

  // The coordinator who granted the intake upgrades on this device.
  const old = { id: made.who.b, privateKey: { type: "seed", seed: made.seeds.b } };
  const me = await continueAs(old);
  await submitOperation(directory, me.did, me.genesis as never);
  phone.ctx.get("keys")?.load({ did: me.did, signer: secretKeySigner(me.secret) });
  const upgrade = phone.ctx.get("upgrade") as UpgradeService;
  expect(await upgrade.link(old, city)).toBe(true);
  const store = phone.ctx.get("store") as RecordClient;
  const first = await upgrade.carryOver(made.who.b, city, made.lines);
  const signed = await store.query({ by: me.did, to: city });
  expect(signed.some((r) => r.header.type === "sola/rule")).toBe(true);
  expect(first.written).toBeGreaterThanOrEqual(1);
  // The grant, naming the V0.3 city, waits: the city has not given them the coordinator back on this device.
  expect(signed.some((r) => r.header.type === "sola/auto")).toBe(false);
  expect(first.forOffice.map((c) => [c.type, c.key])).toEqual([["sola/auto", "g77"]]);
  expect(first.forOffice[0]?.body).toMatchObject({ on: true, key: city, since: "2026-11-02", weekly: false, tags: ["dev"] });

  // In V0.3 the coordinator turns the intake off, as market/sola does. The upgrade runs again (it does each time
  // the page opens): the V0.2 grant is not signed over it.
  await phone.ctx.intercept("keys", { types: ["sola/auto"] }).plugin({
    name: "sola",
    inject: ["store"],
    async apply(ctx: Context) {
      await ctx.store.write({ type: "sola/auto", key: "g77", to: city, body: { name: "builders", on: false } });
    },
  });
  const again = await upgrade.carryOver(made.who.b, city, made.lines);
  expect(again.written).toBe(0);
  expect(again.forOffice).toEqual([]);
  const now = await store.query({ by: me.did, to: city, type: "sola/auto", key: "g77" });
  expect(now.map((r) => r.body?.on)).toEqual([false]);
}, 60_000);
