import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCommands, s } from "@pol/app-kit";
import { AppsService } from "@pol/apps";
import { type App, boot, type ModuleTable, type Profile } from "@pol/boot";
import { appId, codeCid } from "@pol/contract/market";
import { deviceModules } from "@pol/device/modules";
import { NodeStorageService } from "@pol/device/node-storage";
import type { Context } from "cordis";
import { afterEach, describe, expect, test } from "vitest";
import { CommandService } from "../src/index.ts";

const CITY_DID = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const PUBLISHER_DID = "did:zu:pub000000000000000000001";

const customPlugin = {
  name: "app-gizmo",
  apply(ctx: Context): void {
    let counter = 0;
    ctx.provide("model.gizmo", {
      sources: {},
      commands: defineCommands({
        ping: {
          doc: "Ping gizmo and increment counter.",
          effect: "write",
          args: s.object({
            label: s.string(64),
          }),
          ret: s.object({
            label: s.string(64),
            count: s.int(),
          }),
          async run({ label }) {
            counter += 1;
            return { ok: true, data: { label, count: counter } };
          },
        },
      }),
    });
  },
};

const WORKER_COUNTER_BUNDLE = `(require) => {
  const { defineCommands, definePage, s, ui } = require("@pol/app-kit");
  let runs = 0;
  return {
    name: "counter",
    inject: ["views"],
    commands() {
      return defineCommands({
        bump: {
          doc: "Increment an in-worker counter.",
          effect: "write",
          args: s.object({
            step: s.int(),
          }),
          ret: s.object({
            total: s.int(),
            isolated: s.boolean(),
          }),
          async run({ step }) {
            runs += step;
            return {
              ok: true,
              data: {
                total: runs,
                isolated: typeof process === "undefined" && typeof fetch === "undefined",
              },
            };
          },
        },
      });
    },
    apply(ctx) {
      definePage(ctx, {
        state: {},
        render: () => ui.page({ title: "Counter" }, ui.prose("Counter")),
      });
    },
  };
}`;

const MODULES: ModuleTable = {
  ...deviceModules,
  "@pol/apps": async () => AppsService,
  "@pol/command": async () => CommandService,
  "@pol/device/node-storage": async () => NodeStorageService,
  "@pol/test-gizmo": async () => customPlugin,
};

function buildProfile(dir: string, options: { readonly local?: boolean; readonly gizmoDisabled?: boolean } = {}): Profile {
  return {
    name: "command-service-test",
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
          { op: "insert", row: { id: "confirm", name: "@pol/device/confirm", config: { policy: "deny" } } },
          {
            op: "insert",
            row: {
              id: "data",
              name: "@pol/device/data",
              inject: ["nodeStorage"],
              config: { space: "personal", attachToPod: false },
            },
          },
          { op: "insert", row: { id: "link", name: "@pol/device/link", config: {} } },
          { op: "insert", row: { id: "store", name: "@pol/device/store", inject: ["nodeStorage"], config: { dev: true } } },
          { op: "insert", row: { id: "sync", name: "@pol/device/sync", disabled: true } },
          { op: "insert", row: { id: "files", name: "@pol/device/files", inject: ["nodeStorage"] } },
          { op: "insert", row: { id: "projections", name: "@pol/device/projections" } },
          { op: "insert", row: { id: "city", name: "@pol/device/city", config: { city: CITY_DID, label: "Polis" } } },
          { op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "", target: "", lazy: true } } },
          {
            op: "insert",
            row: {
              id: "app-gizmo",
              name: "@pol/test-gizmo",
              ...(options.gizmoDisabled ? { disabled: true } : {}),
            },
          },
          {
            op: "insert",
            row: {
              id: "commands",
              name: "@pol/command",
              config: {
                dir,
                city: CITY_DID,
                local: options.local ?? true,
                target: "",
              },
            },
          },
        ],
      },
    ],
  };
}

describe("CommandService lifecycle", () => {
  const tempDirs: string[] = [];
  let app: App | undefined;

  const makeTempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "pol-command-svc-"));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the command transport waits for the first Pod even when storage loads in several waves", async () => {
    const dir = makeTempDir();
    const steps = Array.from({ length: 10 }, (_, i) => `storage-${i}`).reverse();
    const modules: ModuleTable = {
      ...MODULES,
      ...Object.fromEntries(
        steps.map((name) => [
          name,
          async () => ({
            name,
            async apply(ctx: Context) {
              await new Promise<void>((resolve) => setTimeout(resolve, 12));
              ctx.provide(name, {});
            },
          }),
        ]),
      ),
    };
    app = await boot(
      buildProfile(dir),
      [
        {
          source: "deferred-storage",
          patches: [
            { op: "config", id: "commands", config: { dir, city: "", local: true, target: "" } },
            { op: "config", id: "city", config: { city: "", label: "Polis" } },
            { op: "inject", id: "store", inject: ["nodeStorage", "storage-9"] },
            ...steps.map((name, index) => ({
              op: "insert" as const,
              row: { id: name, name, inject: steps.slice(index + 1, index + 2) },
            })),
          ],
        },
      ],
      { modules },
    );
    expect(app.ctx.commands).toBeInstanceOf(CommandService);
    expect(app.ctx.get("store")).toBeDefined();
  });

  test("discovers arbitrary model.* plugins dynamically and wakes disabled app-* rows without a static model table", async () => {
    const dir = makeTempDir();
    app = await boot(buildProfile(dir, { gizmoDisabled: true }), [], { modules: MODULES });

    expect(app.ctx.commands).toBeInstanceOf(CommandService);
    expect(app.ctx.commands.cityDid).toBe(CITY_DID);
    expect(app.ctx.get("model.gizmo" as never, false)).toBeUndefined();

    const cmds = await app.ctx.commands.commandsOf("gizmo");
    expect(cmds).toBeDefined();
    expect(Object.keys(cmds ?? {})).toEqual(["ping"]);

    const env = app.ctx.commands.dispatchEnv("gizmo", "idem-gizmo-1");
    const first = await cmds?.ping?.run({ label: "hello" }, env);
    expect(first).toEqual({ ok: true, data: { label: "hello", count: 1 } });

    const replay = await cmds?.ping?.run({ label: "hello" }, env);
    expect(replay).toEqual({ ok: true, data: { label: "hello", count: 1 } });
  });

  test("registers --local link/fetch blocker via ctx.effect and tears it down cleanly on dispose()", async () => {
    const dir = makeTempDir();
    app = await boot(buildProfile(dir, { local: true }), [], { modules: MODULES });

    const blocked = app.ctx.bail("link/fetch", new Request("http://city.local.test/.well-known/pol-city"));
    expect(blocked).toBeDefined();
    await expect(blocked).rejects.toThrow("offline (--local mode)");

    const ctxRef = app.ctx;
    await app.dispose();
    app = undefined;

    const afterDispose = ctxRef.bail("link/fetch", new Request("http://city.local.test/.well-known/pol-city"));
    expect(afterDispose).toBeUndefined();
  });

  test("discovers, validates, and executes third-party Worker commands with idempotency", async () => {
    const dir = makeTempDir();
    app = await boot(buildProfile(dir, { local: true }), [], { modules: MODULES });

    const workerAppId = appId(PUBLISHER_DID, "counter");
    await app.ctx.apps.install(
      {
        id: workerAppId,
        publisher: PUBLISHER_DID,
        name: "counter",
        title: "Counter",
        summary: "Test counter worker",
        version: "1.0.0",
        category: "tools",
        cid: codeCid(WORKER_COUNTER_BUNDLE),
        code: WORKER_COUNTER_BUNDLE,
        grants: {},
        services: [],
        icon: "hash",
        color: "blue",
        for: [],
        desk: false,
        notes: "",
        at: 1,
      },
      CITY_DID,
      {},
    );

    const cmds = await app.ctx.commands.commandsOf("counter");
    expect(cmds).toBeDefined();
    expect(Object.keys(cmds ?? {})).toEqual(["bump"]);

    const bad = await cmds?.bump?.run({ step: "not-an-int" }, app.ctx.commands.dispatchEnv("counter"));
    expect(bad?.ok).toBe(false);
    if (bad && !bad.ok) {
      expect(bad.error.code).toBe("invalid");
      expect(bad.error.field).toBe("step");
    }

    const env = app.ctx.commands.dispatchEnv("counter", "worker-idem-1");
    const first = await cmds?.bump?.run({ step: 3 }, env);
    expect(first).toEqual({ ok: true, data: { total: 3, isolated: true } });

    const replay = await cmds?.bump?.run({ step: 3 }, env);
    expect(replay).toEqual({ ok: true, data: { total: 3, isolated: true } });

    const conflict = await cmds?.bump?.run({ step: 5 }, env);
    expect(conflict?.ok).toBe(false);
    if (conflict && !conflict.ok) {
      expect(conflict.error.code).toBe("conflict");
    }

    const schemas = await app.ctx.commands.schemas();
    const counterSchema = schemas.find((entry) => entry.app === "counter");
    expect(counterSchema).toBeDefined();
    expect(Object.keys(counterSchema?.commands ?? {})).toEqual(["bump"]);
  });
});
