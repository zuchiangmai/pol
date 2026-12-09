import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type ModuleTable, type Profile } from "@pol/boot";
import { isCommandMap } from "@pol/contract/outcome";
import { deviceModules } from "@pol/device/modules";
import { NodeStorageService } from "@pol/device/node-storage";
import { UpgradeService } from "@pol/upgrade/device";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as appIdentity from "../src/index.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const HOST = "http://city.localhost";
const DIRECTORY = "http://plc.localhost";

const MODULES: ModuleTable = {
  ...deviceModules,
  "@pol/device/node-storage": async () => NodeStorageService,
  "@pol/upgrade/device": async () => UpgradeService,
  "@pol/app-identity": async () => appIdentity,
};

function buildHeadlessUpgradeProfile(
  dir: string,
  identityConfig: { readonly passive?: boolean; readonly local?: boolean; readonly city?: string; readonly registerUpgrade?: boolean },
): Profile {
  return {
    name: "headless-upgrade-test",
    kind: "device",
    runtime: "node",
    layers: [
      {
        source: "test",
        patches: [
          { op: "insert", row: { id: "node-storage", name: "@pol/device/node-storage", config: { dir } } },
          { op: "insert", row: { id: "keys", name: "@pol/device/keys", inject: ["nodeStorage"] } },
          { op: "insert", row: { id: "services", name: "@pol/device/services" } },
          { op: "insert", row: { id: "env", name: "@pol/device/env" } },
          { op: "insert", row: { id: "confirm", name: "@pol/device/confirm", config: { policy: "approve" } } },
          {
            op: "insert",
            row: {
              id: "data",
              name: "@pol/device/data",
              inject: ["nodeStorage"],
              config: { space: "personal", attachToPod: false },
            },
          },
          { op: "insert", row: { id: "link", name: "@pol/device/link", config: { origin: HOST } } },
          {
            op: "insert",
            row: {
              id: "store",
              name: "@pol/device/store",
              inject: ["nodeStorage"],
              config: { directory: DIRECTORY, dev: true },
            },
          },
          { op: "insert", row: { id: "sync", name: "@pol/device/sync", disabled: true } },
          { op: "insert", row: { id: "files", name: "@pol/device/files", inject: ["nodeStorage"] } },
          { op: "insert", row: { id: "projections", name: "@pol/device/projections" } },
          { op: "insert", row: { id: "city", name: "@pol/device/city", config: { city: CITY, label: "Polis" } } },
          {
            op: "insert",
            row: {
              id: "upgrade",
              name: "@pol/upgrade/device",
              intercept: { data: { read: ["upgrade/steps"], write: ["upgrade/steps"] } },
            },
          },
          {
            op: "insert",
            row: {
              id: "app-identity",
              name: "@pol/app-identity",
              inject: ["nodeStorage", "keys"],
              config: {
                directory: DIRECTORY,
                dev: true,
                host: HOST,
                city: identityConfig.city ?? CITY,
                passive: identityConfig.passive ?? false,
                local: identityConfig.local ?? false,
                registerUpgrade: identityConfig.registerUpgrade ?? true,
              },
            },
          },
        ],
      },
    ],
  };
}

describe("@pol/app-identity self-registering model.upgrade", () => {
  const tempDirs: string[] = [];
  let app: App | undefined;

  const makeTempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "pol-identity-upgrade-"));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(async () => {
    vi.restoreAllMocks();
    await app?.dispose();
    app = undefined;
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("self-registers model.upgrade automatically when passive is false and upgrade is active", async () => {
    vi.stubGlobal("fetch", async () => new Response("offline", { status: 503 }));
    const dir = makeTempDir();
    app = await boot(buildHeadlessUpgradeProfile(dir, { passive: false, city: "" }), [], { modules: MODULES });

    const upgradeModel = app.ctx.get("model.upgrade");
    expect(upgradeModel).toBeDefined();
    expect(isCommandMap(upgradeModel?.commands)).toBe(true);
    expect(Object.keys(upgradeModel?.commands ?? {})).toEqual(
      expect.arrayContaining(["status", "inspect", "readKey", "migrate", "checkName", "setName"]),
    );

    const status = await upgradeModel?.commands.status.run({});
    expect(status?.ok).toBe(true);
    if (status?.ok) {
      expect(status.data).toMatchObject({ busy: false, foundCount: 0, steps: [] });
    }
    expect(() =>
      app?.ctx.upgrade.model({
        city: "did:zu:other",
        submit: async () => undefined,
        isCurrentKey: async () => false,
        keep: async () => undefined,
      }),
    ).toThrow(CITY);
  });

  test("does not self-register model.upgrade when registerUpgrade is false (default)", async () => {
    vi.stubGlobal("fetch", async () => new Response("offline", { status: 503 }));
    const dir = makeTempDir();
    app = await boot(buildHeadlessUpgradeProfile(dir, { passive: false, registerUpgrade: false }), [], { modules: MODULES });

    expect(app.ctx.get("model.upgrade")).toBeUndefined();
  });

  test("does not self-register model.upgrade when passive is true", async () => {
    vi.stubGlobal("fetch", async () => new Response("offline", { status: 503 }));
    const dir = makeTempDir();
    app = await boot(buildHeadlessUpgradeProfile(dir, { passive: true }), [], { modules: MODULES });

    expect(app.ctx.get("model.upgrade")).toBeUndefined();
  });

  test("honors local: true without making directory network calls", async () => {
    const fetchSpy = vi.fn(async () => new Response("unexpected", { status: 500 }));
    vi.stubGlobal("fetch", fetchSpy);
    const dir = makeTempDir();
    app = await boot(buildHeadlessUpgradeProfile(dir, { passive: false, local: true }), [], { modules: MODULES });

    const upgradeModel = app.ctx.get("model.upgrade");
    expect(upgradeModel).toBeDefined();
    const status = await upgradeModel?.commands.status.run({});
    expect(status?.ok).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
