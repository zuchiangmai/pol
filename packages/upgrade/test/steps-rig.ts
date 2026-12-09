import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import type { DataService, RecordClient } from "@pol/device";
import { profiles } from "@pol/profiles";
import {
  createGenesis,
  DidResolver,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  secretKeySigner,
  submitOperation,
  toHex,
} from "@pol/zu";
import type { Held } from "../src/continuity.ts";
import type { Line } from "../src/corpus.ts";
import type { UpgradeService } from "../src/device.ts";
import type { UpgradeModel } from "../src/model.ts";
import type { OldEntry } from "../src/old.ts";

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

const HOST_ROWS = ["http", "did", "auth", "records", "sync", "blobs", "cities", "svc", "garden"];

export interface Phone {
  readonly app: App;
  readonly store: RecordClient;
  readonly upgrade: UpgradeService;
  readonly model: UpgradeModel;
  readonly submitted: string[];
  readonly kept: Held[];
  did(): string | undefined;
  ownData(): string[];
}

export interface Rig {
  readonly origin: string;
  readonly directory: string;
  readonly city: string;
  host(upgrade: boolean, more?: Layer["patches"]): Promise<App>;
  phone(name: string, olds?: readonly OldEntry[], lines?: readonly Line[]): Promise<Phone>;
  end(): Promise<void>;
}

export async function rig(dir: string, v02City: string): Promise<Rig> {
  const apps: App[] = [];
  mkdirSync(join(dir, "data"), { recursive: true });
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  const origin = `http://127.0.0.1:${hostPort}`;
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
  const citySecret = randomSecretKey();
  const cityRotation = randomRotationSecret("p256");
  const { did: city, op } = await createGenesis({
    rotation: rotationKey("p256", cityRotation),
    zuKeys: [secretKeySigner(citySecret).pub],
    services: { pol: { type: "city", endpoint: origin } },
  });
  await submitOperation(directory, city, op);
  writeFileSync(
    join(dir, "city.json"),
    JSON.stringify({ did: city, secret: toHex(citySecret), rotation: { curve: "p256", secret: toHex(cityRotation) } }),
  );
  const resolver = new DidResolver({ directory, dev: true, refreshMs: 0 });

  return {
    origin,
    directory,
    city,
    async host(upgrade, more = []) {
      const app = await boot(profiles.dev, [
        {
          source: "test",
          patches: [
            { op: "config", id: "log", config: { level: 0 } },
            { op: "disabled", id: "devdir", disabled: true },
            { op: "config", id: "http", config: { port: hostPort, hostname: "127.0.0.1", origins: [] } },
            { op: "config", id: "did", config: { data: join(dir, "data"), directory, dev: true } },
            { op: "config", id: "records", config: { data: join(dir, "data") } },
            { op: "config", id: "cities", config: { keyFile: join(dir, "city.json"), create: false, endpoint: origin, admit: "manual" } },
            {
              op: "config",
              id: "upgrade",
              config: { from: join(dir, "KEEP"), city: v02City, roster: join(dir, "roster.json"), keyFile: join(dir, "city.json") },
            },
            { op: "disabled", id: "upgrade", disabled: !upgrade },
            ...more,
          ],
        },
      ]);
      apps.push(app);
      return app;
    },
    async phone(name, olds = [], lines = []) {
      const layer: Layer = {
        source: "test",
        patches: [
          { op: "config", id: "log", config: { level: 0 } },
          ...["host", "confirm", "app-push", "app-workshop", "app-services", "app-passport", "garden"].map((id) => ({
            op: "disabled" as const,
            id,
            disabled: true,
          })),
          { op: "config", id: "link", config: { origin, deadlineMs: 1500, downAfterMs: 300, retryBaseMs: 50, retryMaxMs: 200 } },
          { op: "config", id: "store", config: { directory, dev: true, keep: "memory", name } },
          { op: "config", id: "city", config: { city, label: "本城" } },
        ],
      };
      const app = await boot(profiles.device, [layer], {
        modules: { ...deviceModules, "@pol/upgrade/device": () => import("../src/device.ts") },
      });
      apps.push(app);
      const upgrade = app.ctx.get("upgrade") as UpgradeService;
      const submitted: string[] = [];
      const kept: Held[] = [];
      const model = upgrade.model({
        city,
        async submit(did, genesis) {
          await submitOperation(directory, did, genesis);
          submitted.push(did);
        },
        isCurrentKey: (did, pub) => resolver.isCurrentKey(did, pub),
        async keep(held) {
          kept.push(held);
          app.ctx.get("keys")?.load({ did: held.did, signer: secretKeySigner(held.secret) });
        },
        olds: async () => olds,
        readOld: async () => [...lines],
      });
      return {
        app,
        store: app.ctx.get("store") as RecordClient,
        upgrade,
        model,
        submitted,
        kept,
        did: () => app.ctx.get("keys")?.did(),
        ownData: () => (app.ctx.get("data") as DataService).sealed().map((item) => `${item.type} ${item.key}`),
      };
    },
    async end() {
      for (const app of apps.reverse()) await app.dispose().catch(() => undefined);
      apps.length = 0;
    },
  };
}
