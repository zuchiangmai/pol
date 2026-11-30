import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boot, type Profile } from "@pol/boot";
import { identityOf } from "@pol/contract/identity";
import { deviceModules, LinkError, SEALED_TYPE } from "@pol/device";
import { createHandler, LiveBus, Storage } from "@pol/host";
import { PlacesService } from "@pol/places";
import {
  authorize,
  createVaultKeyring,
  deriveRecoveryAgeIdentity,
  deriveVaultKey,
  encodeVaultKeyring,
  publicKeyOf,
  randomRotationSecret,
  randomSecretKey,
  secretKeySigner,
  toMultikey,
} from "@pol/zu";
import { identityToRecipient } from "age-encryption";
import type { Context } from "cordis";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PodService } from "../src/index.ts";

const CITY_A = "did:zu:cityacityacityacityacity";
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const EVE = "did:zu:eveeveeveeveeveeveeveeve";
const ORIGIN = "http://city-sim.test";
const NOWHERE = "http://127.0.0.1:9";
const NOTE_SPEC = { type: "sim/note", reach: "self" } as const;

interface SimDevice {
  readonly id: number;
  readonly pub: string;
  readonly ctx: Context;
  readonly appCtx: Context;
  online: boolean;
  revoked: boolean;
}

interface SimModel {
  readonly postRevokeKeysByVictim: Map<number, Set<string>>;
  currentKv: number;
  activeDeviceCount: number;
  seq: number;
}

interface SimReal {
  readonly devices: SimDevice[];
  readonly activeKeys: Set<string>;
  readonly removedKeys: Map<string, number>;
  readonly rotationSecret: Uint8Array;
  readonly recoveryAgeId: string;
  readonly recoveryRecip: string;
  readonly handle: (req: Request) => Promise<Response>;
  spawnDevice(secret: Uint8Array, vault: Uint8Array | undefined, recAge: string | undefined, online: boolean): Promise<SimDevice>;
}

class PutNoteCommand implements fc.AsyncCommand<SimModel, SimReal> {
  readonly devIdx: number;
  readonly key: string;
  readonly text: string;
  constructor(devIdx: number, key: string, text: string) {
    this.devIdx = devIdx;
    this.key = key;
    this.text = text;
  }

  check(m: Readonly<SimModel>): boolean {
    return m.activeDeviceCount > 0;
  }

  async run(m: SimModel, r: SimReal): Promise<void> {
    const active = r.devices.filter((d) => !d.revoked);
    const target = active[this.devIdx % active.length];
    if (!target) return;
    m.seq += 1;
    const isFreshPostRevoke = target.online && target.ctx.keys.kv() === m.currentKv && m.postRevokeKeysByVictim.size > 0;
    const actualKey = isFreshPostRevoke ? `secret-kv${m.currentKv}-${m.seq}` : this.key;
    const at = Date.now() + m.seq;
    await target.appCtx.pod.put(NOTE_SPEC, { key: actualKey, body: { text: this.text }, at });
    if (isFreshPostRevoke) {
      for (const [victimId, keys] of m.postRevokeKeysByVictim) {
        const victim = r.devices.find((d) => d.id === victimId);
        if (victim && victim.ctx.keys.kv() < m.currentKv) {
          keys.add(actualKey);
        }
      }
    }
  }

  toString(): string {
    return `PutNote(dev=${this.devIdx}, key=${this.key}, text=${this.text})`;
  }
}

class RemoveNoteCommand implements fc.AsyncCommand<SimModel, SimReal> {
  readonly devIdx: number;
  readonly key: string;
  constructor(devIdx: number, key: string) {
    this.devIdx = devIdx;
    this.key = key;
  }

  check(m: Readonly<SimModel>): boolean {
    return m.activeDeviceCount > 0 && m.seq > 0;
  }

  async run(_m: SimModel, r: SimReal): Promise<void> {
    const active = r.devices.filter((d) => !d.revoked && d.online);
    const pool = active.length > 0 ? active : r.devices.filter((d) => !d.revoked);
    const target = pool[this.devIdx % pool.length];
    if (!target) return;
    await target.appCtx.pod.remove(NOTE_SPEC, { key: this.key });
  }

  toString(): string {
    return `RemoveNote(dev=${this.devIdx}, key=${this.key})`;
  }
}

class ToggleOnlineCommand implements fc.AsyncCommand<SimModel, SimReal> {
  readonly devIdx: number;
  readonly online: boolean;
  constructor(devIdx: number, online: boolean) {
    this.devIdx = devIdx;
    this.online = online;
  }

  check(m: Readonly<SimModel>): boolean {
    return m.activeDeviceCount > 0;
  }

  async run(_m: SimModel, r: SimReal): Promise<void> {
    const active = r.devices.filter((d) => !d.revoked);
    const target = active[this.devIdx % active.length];
    if (!target) return;
    target.online = this.online;
    if (this.online) {
      await target.ctx.sync.now().catch(() => undefined);
    }
  }

  toString(): string {
    return `ToggleOnline(dev=${this.devIdx}, online=${this.online})`;
  }
}

class RecoverAppendDeviceCommand implements fc.AsyncCommand<SimModel, SimReal> {
  check(m: Readonly<SimModel>): boolean {
    return m.activeDeviceCount < 4;
  }

  async run(m: SimModel, r: SimReal): Promise<void> {
    const secret = randomSecretKey();
    const pub = toMultikey(publicKeyOf(secret));
    r.activeKeys.add(pub);
    const initialVault = encodeVaultKeyring(createVaultKeyring(deriveVaultKey(ALICE, r.rotationSecret), r.recoveryRecip));
    const dev = await r.spawnDevice(secret, initialVault, r.recoveryAgeId, true);
    await dev.ctx.pod.syncKeychain();
    m.activeDeviceCount += 1;
  }

  toString(): string {
    return "RecoverAppendDevice()";
  }
}

class RevokeAndRotateCommand implements fc.AsyncCommand<SimModel, SimReal> {
  readonly victimIdx: number;
  constructor(victimIdx: number) {
    this.victimIdx = victimIdx;
  }

  check(m: Readonly<SimModel>): boolean {
    return m.activeDeviceCount >= 2;
  }

  async run(m: SimModel, r: SimReal): Promise<void> {
    const active = r.devices.filter((d) => !d.revoked);
    if (active.length < 2) return;
    const victim = active[this.victimIdx % active.length];
    const survivor = active.find((d) => d !== victim);
    if (!victim || !survivor) return;

    survivor.online = true;
    await survivor.ctx.sync.now().catch(() => undefined);

    victim.revoked = true;
    r.activeKeys.delete(victim.pub);
    r.removedKeys.set(victim.pub, Date.now() + 2_000);
    m.activeDeviceCount -= 1;

    const rotated = await survivor.ctx.pod.rotateVault();
    await survivor.ctx.sync.now().catch(() => undefined);
    m.currentKv = Math.max(m.currentKv, rotated.currentKv);
    m.postRevokeKeysByVictim.set(victim.id, new Set());
  }

  toString(): string {
    return `RevokeAndRotate(victim=${this.victimIdx})`;
  }
}

describe("stateful multi-device E2EE simulation (fast-check asyncModelRun)", () => {
  const runE2eeSimulation = async (assertOpts: fc.Parameters<[Iterable<fc.AsyncCommand<SimModel, SimReal>>]>, replayPath?: string) => {
    const cmdArbs = [
      fc
        .tuple(
          fc.integer({ min: 0, max: 5 }),
          fc.constantFrom("n1", "n2", "n3", "n4", "n5"),
          fc.constantFrom("alpha", "beta", "gamma", "delta"),
        )
        .map(([d, k, t]) => new PutNoteCommand(d, k, t)),
      fc.tuple(fc.integer({ min: 0, max: 5 }), fc.constantFrom("n1", "n2", "n3")).map(([d, k]) => new RemoveNoteCommand(d, k)),
      fc.tuple(fc.integer({ min: 0, max: 5 }), fc.boolean()).map(([d, on]) => new ToggleOnlineCommand(d, on)),
      fc.constant(new RecoverAppendDeviceCommand()),
      fc.integer({ min: 0, max: 5 }).map((v) => new RevokeAndRotateCommand(v)),
    ];

    await fc.assert(
      fc.asyncProperty(
        fc.commands(cmdArbs, replayPath === undefined ? { maxCommands: 15 } : { maxCommands: 15, replayPath }),
        async (cmds) => {
          const hostRoot = mkdtempSync(join(tmpdir(), "pol-e2ee-sim-"));
          const storage = new Storage(hostRoot);
          const live = new LiveBus();
          const activeKeys = new Set<string>();
          const removedKeys = new Map<string, number>();
          const eveSecret = randomSecretKey();
          const evePub = toMultikey(publicKeyOf(eveSecret));
          const stops: (() => Promise<void>)[] = [];

          const handle = createHandler({
            storage,
            live,
            keys: {
              isKeyOf: (by, pub, at) => {
                if (by === EVE) return pub === evePub;
                if (by !== ALICE) return false;
                if (activeKeys.has(pub)) return true;
                const rem = removedKeys.get(pub);
                return rem !== undefined && BigInt(at) <= BigInt(rem);
              },
              isCurrentKey: (by, pub) => (by === EVE ? pub === evePub : by === ALICE && activeKeys.has(pub)),
            },
          });

          try {
            const rotationSecret = randomRotationSecret("p256");
            const recoveryAgeId = deriveRecoveryAgeIdentity(ALICE, rotationSecret);
            const recoveryRecip = await identityToRecipient(recoveryAgeId);
            const devices: SimDevice[] = [];
            let nextId = 0;

            const spawnDevice = async (
              secret: Uint8Array,
              vault: Uint8Array | undefined,
              recAge: string | undefined,
              online: boolean,
            ): Promise<SimDevice> => {
              const id = nextId++;
              const pub = toMultikey(publicKeyOf(secret));
              let appCtx: Context | undefined;
              const profile: Profile = {
                name: `sim-dev-${id}`,
                kind: "device",
                layers: [
                  {
                    source: "sim",
                    patches: [
                      { op: "insert", row: { id: "keys", name: "@pol/device/keys", config: { sensitive: [] } } },
                      {
                        op: "insert",
                        row: {
                          id: "link",
                          name: "@pol/device/link",
                          config: { origin: ORIGIN, deadlineMs: 800, downAfterMs: 120, retryBaseMs: 10, retryMaxMs: 30 },
                        },
                      },
                      {
                        op: "insert",
                        row: { id: "store", name: "@pol/device/store", config: { directory: NOWHERE, dev: true, keep: "memory" } },
                      },
                      {
                        op: "insert",
                        row: { id: "files", name: "@pol/device/files", config: { keep: "memory", tickMs: 20, recheckMs: 40 } },
                      },
                      {
                        op: "insert",
                        row: {
                          id: "sync",
                          name: "@pol/device/sync",
                          config: { firstReadMs: 300, settleMs: 25, tickMs: 20, live: true, liveJitterMs: 0, liveSpreadMs: 0 },
                        },
                      },
                      { op: "insert", row: { id: "city", name: "@pol/device/city", config: { city: CITY_A, label: "City A" } } },
                      {
                        op: "insert",
                        row: {
                          id: "places",
                          name: "@pol/places",
                          config: { home: CITY_A, current: CITY_A, anchor: CITY_A, key: "", background: false, dev: true },
                        },
                      },
                      {
                        op: "insert",
                        row: {
                          id: "pod",
                          name: "@pol/pod",
                          config: { anchor: CITY_A },
                          intercept: { keys: { types: [SEALED_TYPE] }, files: { write: ["application/octet-stream"] } },
                        },
                      },
                      {
                        op: "insert",
                        row: {
                          id: "sim-app",
                          name: "@app/sim",
                          intercept: { data: { read: ["sim/note"], write: ["sim/note"] } },
                        },
                      },
                    ],
                  },
                ],
              };

              const booted = await boot(profile, [], {
                modules: {
                  ...deviceModules,
                  "@pol/places": async () => PlacesService,
                  "@pol/pod": async () => PodService,
                  "@app/sim": async () => ({
                    name: "sim-app",
                    inject: ["pod"],
                    apply(c: Context) {
                      appCtx = c;
                    },
                  }),
                },
              });
              stops.push(() => booted.dispose());
              if (!appCtx) throw new Error("missing sim-app ctx");

              const simDev: SimDevice = { id, pub, ctx: booted.ctx, appCtx, online, revoked: false };
              booted.ctx.on("link/fetch", async (req) => {
                if (!simDev.online) throw new LinkError("offline", 0, "simulated offline");
                return handle(req);
              });
              booted.ctx.on("store/is-key", async (by, keyPub, at) => {
                if (by !== ALICE) return false;
                if (activeKeys.has(keyPub)) return true;
                const rem = removedKeys.get(keyPub);
                return rem !== undefined && BigInt(at) <= BigInt(rem);
              });
              booted.ctx.on("pod/current-keys", () => [...activeKeys]);

              booted.ctx.keys.load(identityOf(ALICE, secret, vault, recAge));
              devices.push(simDev);
              return simDev;
            };

            const s0 = randomSecretKey();
            activeKeys.add(toMultikey(publicKeyOf(s0)));
            const ring0 = encodeVaultKeyring(createVaultKeyring(deriveVaultKey(ALICE, rotationSecret), recoveryRecip));
            const dev0 = await spawnDevice(s0, ring0, undefined, true);
            await dev0.ctx.pod.syncKeychain();

            const model: SimModel = {
              postRevokeKeysByVictim: new Map(),
              currentKv: 1,
              activeDeviceCount: 1,
              seq: 0,
            };
            const real: SimReal = {
              devices,
              activeKeys,
              removedKeys,
              rotationSecret,
              recoveryAgeId,
              recoveryRecip,
              handle,
              spawnDevice,
            };

            await fc.asyncModelRun(() => ({ model, real }), cmds);

            const activeDevices = devices.filter((d) => !d.revoked);
            for (const d of activeDevices) {
              d.online = true;
            }
            for (let round = 0; round < 3; round++) {
              for (const d of activeDevices) {
                await d.ctx.sync.now().catch(() => undefined);
                await d.ctx.store.want({ by: ALICE, type: SEALED_TYPE }).catch(() => undefined);
                await d.ctx.pod.syncKeychain().catch(() => undefined);
              }
              await new Promise((r) => setTimeout(r, 40));
            }

            const firstActive = activeDevices[0];
            expect(firstActive).toBeDefined();
            if (firstActive) {
              const baselineRows = await firstActive.appCtx.pod.query(NOTE_SPEC);
              const baselineMap = new Map(baselineRows.map((row) => [row.key, row.body.text]));

              for (const d of activeDevices) {
                expect(d.ctx.keys.kv()).toBe(model.currentKv);
                const rows = await d.appCtx.pod.query(NOTE_SPEC);
                const rowMap = new Map(rows.map((row) => [row.key, row.body.text]));
                expect(rowMap).toEqual(baselineMap);
              }
            }

            for (const victim of devices.filter((d) => d.revoked)) {
              const forbidden = model.postRevokeKeysByVictim.get(victim.id);
              if (!forbidden || forbidden.size === 0) continue;
              const victimRows = await victim.appCtx.pod.query(NOTE_SPEC);
              for (const fKey of forbidden) {
                expect(victimRows.some((r) => r.key === fKey)).toBe(false);
              }
            }

            const eveUrl = `${ORIGIN}/.well-known/zu-recs?by=${encodeURIComponent(ALICE)}&type=${encodeURIComponent(SEALED_TYPE)}`;
            const eveAuth = await authorize(EVE, eveUrl, secretKeySigner(eveSecret));
            const eveRes = await handle(new Request(eveUrl, { headers: { authorization: eveAuth } }));
            expect(eveRes.status).toBe(403);
          } finally {
            for (const stop of stops.splice(0)) await stop();
            storage.close();
            rmSync(hostRoot, { recursive: true, force: true });
          }
        },
      ),
      assertOpts,
    );
  };

  it("converges deterministically on seed 59506239 append-recovery concurrent row write counterexample", async () => {
    await runE2eeSimulation({ seed: 59506239, path: "10:3:2:5", endOnFailure: true }, "AHBM:K");
  }, 30_000);

  it("converges across offline partitions, append-recovery devices, and vault rotations while enforcing forward secrecy and host me/* isolation", async () => {
    await runE2eeSimulation({ numRuns: 18 });
  }, 60_000);
});
