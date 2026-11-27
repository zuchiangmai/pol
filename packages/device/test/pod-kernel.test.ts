import { boot, type Profile } from "@pol/boot";
import { facade } from "@pol/boot/sandbox";
import { Cid, RAW, utf8 } from "@pol/zu";
import type { Context } from "cordis";
import { describe, expect, it } from "vitest";
import { DataError, type DataService, deviceModules, FileError } from "../src/index.ts";

const NOWHERE = "http://127.0.0.1:9";

describe("Pod kernel capabilities (@pol/device)", () => {
  it("registers both personal and isolated health data spaces on store, supports export/import/clear, and blocks @app/* callers", async () => {
    let healthData: DataService | undefined;
    const profile: Profile = {
      name: "test-pod-kernel",
      kind: "device",
      layers: [
        {
          source: "test",
          patches: [
            { op: "insert", row: { id: "link", name: "@pol/device/link", config: { origin: NOWHERE } } },
            { op: "insert", row: { id: "data", name: "@pol/device/data", config: { space: "personal", keep: "memory" } } },
            {
              op: "insert",
              row: {
                id: "health",
                name: "group",
                group: true,
                isolate: { data: "health" },
                config: [
                  { id: "data-health", name: "@pol/device/data", config: { space: "health", keep: "memory" } },
                  {
                    id: "writer",
                    name: "test/health-writer",
                    intercept: { data: { read: ["health/secret"], write: ["health/secret"] } },
                  },
                ],
              },
            },
            // Store starts AFTER both data spaces, verifying `internal/service` hook registration.
            { op: "insert", row: { id: "store", name: "@pol/device/store", config: { directory: NOWHERE, dev: true, keep: "memory" } } },
            { op: "insert", row: { id: "files", name: "@pol/device/files", config: { keep: "memory" } } },
            {
              op: "insert",
              row: {
                id: "personal-writer",
                name: "test/personal-writer",
                intercept: { data: { read: ["local/history"], write: ["local/history"] } },
              },
            },
          ],
        },
      ],
    };

    const app = await boot(profile, [], {
      modules: {
        ...deviceModules,
        "test/health-writer": async () => ({
          name: "health-writer",
          inject: ["data"],
          apply(ctx: Context) {
            healthData = ctx.data;
          },
        }),
        "test/personal-writer": async () => ({
          name: "personal-writer",
          inject: ["data"],
          async apply(ctx: Context) {
            await ctx.data.write("local/history", "k1", { text: "sent file" });
          },
        }),
      },
    });
    try {
      expect(healthData).toBeDefined();
      await healthData!.write("health/secret", "root", { key: Uint8Array.of(1, 2, 3, 4) });

      const spaces = app.ctx.store.dataSpaces();
      expect(spaces.map((s) => s.space)).toEqual(["health", "personal"]);

      const healthHandle = spaces.find((s) => s.space === "health")!;
      const stats = await healthHandle.stats(app.ctx);
      expect(stats).toHaveLength(1);
      expect(stats[0]?.type).toBe("health/secret");
      expect(stats[0]?.count).toBe(1);

      const exported = await healthHandle.exportItems(app.ctx);
      expect(exported).toEqual([{ type: "health/secret", key: "root", value: { key: Uint8Array.of(1, 2, 3, 4) } }]);

      const cleared = await healthHandle.clearType(app.ctx, "health/secret");
      expect(cleared).toBe(1);
      expect(await healthHandle.stats(app.ctx)).toEqual([]);

      const restored = await healthHandle.importItems(app.ctx, exported);
      expect(restored).toBe(1);
      expect(await healthData!.read("health/secret")).toEqual([{ key: "root", value: { key: Uint8Array.of(1, 2, 3, 4) } }]);

      // App-compartment callers are blocked both by facade and by assertKernelCaller.
      const fakeAppCtx = {
        fiber: { name: "@app/evil", inject: { store: true, files: true } },
        get: (k: string) => app.ctx.get(k),
      } as never;
      expect(() => (facade(fakeAppCtx) as Context).store.dataSpaces()).toThrow();
      await expect(healthHandle.exportItems(fakeAppCtx)).rejects.toThrow(DataError);

      // FileService inventory and verified raw blob accept.
      const raw = utf8("raw audio bytes");
      const cid = Cid.of(RAW, raw).toString();
      expect(await app.ctx.files.accept(cid, Uint8Array.of(9, 9), "audio/webm")).toBe("bad");
      expect(await app.ctx.files.accept(cid, raw, "audio/webm", false)).toBe("kept");
      expect(await app.ctx.files.accept(cid, raw, "audio/webm", false)).toBe("held");
      const inv = await app.ctx.files.inventory();
      expect(inv).toEqual([{ cid, size: raw.length, type: "audio/webm", usedAt: expect.any(Number) }]);
      expect(await app.ctx.files.bytesLocal(cid)).toEqual(raw);
      await expect(app.ctx.files.accept.call({ ...app.ctx.files, ctx: fakeAppCtx }, cid, raw)).rejects.toThrow(FileError);
    } finally {
      await app.dispose();
    }
  });

  it("excludes standalone spaces configured with attachToPod: false (such as health) from store.dataSpaces()", async () => {
    let healthData: DataService | undefined;
    const profile: Profile = {
      name: "test-pod-detach-health",
      kind: "device",
      layers: [
        {
          source: "test",
          patches: [
            { op: "insert", row: { id: "link", name: "@pol/device/link", config: { origin: NOWHERE } } },
            { op: "insert", row: { id: "data", name: "@pol/device/data", config: { space: "personal", keep: "memory" } } },
            {
              op: "insert",
              row: {
                id: "health",
                name: "group",
                group: true,
                isolate: { data: "health" },
                config: [
                  {
                    id: "data-health",
                    name: "@pol/device/data",
                    config: { space: "health", keep: "memory", attachToPod: false },
                  },
                  {
                    id: "writer",
                    name: "test/health-writer",
                    intercept: { data: { read: ["health/secret"], write: ["health/secret"] } },
                  },
                ],
              },
            },
            { op: "insert", row: { id: "store", name: "@pol/device/store", config: { directory: NOWHERE, dev: true, keep: "memory" } } },
          ],
        },
      ],
    };

    const app = await boot(profile, [], {
      modules: {
        ...deviceModules,
        "test/health-writer": async () => ({
          name: "health-writer",
          inject: ["data"],
          apply(ctx: Context) {
            healthData = ctx.data;
          },
        }),
      },
    });
    try {
      await healthData!.write("health/secret", "root", { key: Uint8Array.of(9, 9) });
      expect(await healthData!.read("health/secret")).toEqual([{ key: "root", value: { key: Uint8Array.of(9, 9) } }]);
      expect(app.ctx.store.dataSpaces().map((s) => s.space)).toEqual(["personal"]);
    } finally {
      await app.dispose();
    }
  });
});
