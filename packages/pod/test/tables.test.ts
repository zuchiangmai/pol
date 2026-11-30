import { defineTable, s } from "@pol/app-kit";
import { boot, type Profile } from "@pol/boot";
import { facade } from "@pol/boot/sandbox";
import { deviceModules, identityOf } from "@pol/device";
import { PlacesService } from "@pol/places";
import { bodyCid, encode, fromHex, recordCid, signRecord, utf8 } from "@pol/zu";
import type { Context } from "cordis";
import { describe, expect, it, vi } from "vitest";
import PodService from "../src/index.ts";

const NOWHERE = "http://127.0.0.1:9";
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const ALICE_SEED = fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b3269197b3269131cae7f60".slice(0, 64));
const aliceId = identityOf(ALICE, ALICE_SEED);
const CITY_A = "did:zu:cityaaaaaaaaaaaaaaaaaaaa";
const CITY_B = "did:zu:citybbbbbbbbbbbbbbbbbbbb";

const EventRow = defineTable({
  type: "ev/event",
  reach: "public",
  schema: s.object({
    title: s.string(),
    start: s.number(),
    end: s.number(),
  }),
  indexes: {
    start: { field: "start", kind: "number" },
  },
});

const DraftRow = defineTable({
  type: "notes/draft",
  reach: "self",
  schema: s.object({
    title: s.string(),
    text: s.string(),
    rank: s.number(),
  }),
  indexes: {
    rank: { field: "rank", kind: "number" },
  },
});

const PrefRow = defineTable({
  type: "events/pref",
  reach: "device",
  schema: s.object({
    view: s.string(),
    when: s.string(),
  }),
});

describe("Unified Pod table driver (@pol/pod + @pol/app-kit defineTable)", () => {
  it("supports public, self (me/box CLSet), and device tables with secondary range scans, incremental updates, and SES grant guards", async () => {
    let appCtx!: Context;
    let evilCtx!: Context;

    const profile: Profile = {
      name: "test-pod-tables",
      kind: "device",
      layers: [
        {
          source: "test",
          patches: [
            { op: "insert", row: { id: "keys", name: "@pol/device/keys", config: { sensitive: [] } } },
            { op: "insert", row: { id: "link", name: "@pol/device/link", config: { origin: NOWHERE } } },
            { op: "insert", row: { id: "data", name: "@pol/device/data", config: { space: "personal", keep: "memory" } } },
            { op: "insert", row: { id: "store", name: "@pol/device/store", config: { directory: NOWHERE, dev: true, keep: "memory" } } },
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
              row: { id: "pod", name: "@pol/pod", config: { anchor: CITY_A }, intercept: { keys: { types: ["me/box"] } } },
            },
            {
              op: "insert",
              row: {
                id: "@app/events",
                name: "test/events-app",
                intercept: {
                  keys: { types: ["ev/event"] },
                  data: { read: ["notes/draft", "events/pref"], write: ["notes/draft", "events/pref"] },
                },
              },
            },
            {
              op: "insert",
              row: {
                id: "@app/evil",
                name: "test/evil-app",
                intercept: { keys: { types: [] }, data: { read: [], write: [] } },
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
        "test/events-app": async () => ({
          name: "@app/events",
          inject: ["pod", "store", "data"],
          apply(ctx: Context) {
            appCtx = facade(ctx);
          },
        }),
        "test/evil-app": async () => ({
          name: "@app/evil",
          inject: ["pod", "store", "data"],
          apply(ctx: Context) {
            evilCtx = facade(ctx);
          },
        }),
      },
    });

    try {
      booted.ctx.on("store/is-key", async (by, pub) => by === ALICE && pub === aliceId.signer.pub);
      booted.ctx.keys.load(aliceId);

      expect(() => (appCtx.pod as unknown as { tables(): unknown }).tables()).toThrow(/does not offer tables/);
      await expect(EventRow.put(evilCtx.pod, { key: "x", body: { title: "Denied", start: 1, end: 2 } })).rejects.toThrow();
      await expect(DraftRow.put(evilCtx.pod, { key: "d", body: { title: "No", text: "No", rank: 1 } })).rejects.toThrow();
      await expect(
        EventRow.put(appCtx.pod, { key: "cross", to: CITY_B, body: { title: "Wrong city", start: 1, end: 2 } }),
      ).rejects.toThrow();

      const windowLive = EventRow.live(appCtx.pod, {
        where: { index: "start", gte: 1500, lt: 3500 },
        order: "asc",
      });
      await windowLive.ready();
      expect(windowLive.getSnapshot()).toEqual([]);

      await EventRow.put(appCtx.pod, { key: "e1", body: { title: "Early", start: 1000, end: 1200 } });
      await EventRow.put(appCtx.pod, { key: "e2", body: { title: "Mid B", start: 2500, end: 2700 } });
      await EventRow.put(appCtx.pod, { key: "e3", body: { title: "Mid A", start: 1800, end: 2000 } });
      await EventRow.put(appCtx.pod, { key: "e4", body: { title: "Late", start: 4000, end: 4200 } });
      await new Promise((r) => setTimeout(r, 15));

      expect(windowLive.getSnapshot().map((r) => [r.key, r.body.title])).toEqual([
        ["e3", "Mid A"],
        ["e2", "Mid B"],
      ]);

      await EventRow.put(appCtx.pod, { key: "e1", body: { title: "Moved In", start: 2100, end: 2300 } });
      await EventRow.remove(appCtx.pod, { key: "e3" });
      await new Promise((r) => setTimeout(r, 15));

      expect(windowLive.getSnapshot().map((r) => [r.key, r.body.title])).toEqual([
        ["e1", "Moved In"],
        ["e2", "Mid B"],
      ]);

      await DraftRow.put(appCtx.pod, { key: "d1", body: { title: "Second", text: "B", rank: 20 } });
      await DraftRow.put(appCtx.pod, { key: "d2", body: { title: "First", text: "A", rank: 10 } });
      const drafts = await DraftRow.query(appCtx.pod, { where: { index: "rank", gte: 0 }, order: "asc" });
      expect(drafts.map((d) => d.body.title)).toEqual(["First", "Second"]);

      await DraftRow.remove(appCtx.pod, { key: "d2" });
      expect((await DraftRow.query(appCtx.pod)).map((d) => d.key)).toEqual(["d1"]);

      await DraftRow.put(appCtx.pod, { key: "d2", body: { title: "Resurrected", text: "A2", rank: 5 } });
      expect((await DraftRow.query(appCtx.pod, { where: { index: "rank", gte: 0 }, order: "asc" })).map((d) => d.body.title)).toEqual([
        "Resurrected",
        "Second",
      ]);

      await PrefRow.put(appCtx.pod, { key: "pref", body: { view: "calendar", when: "week" } });
      expect((await PrefRow.get(appCtx.pod, "pref"))?.body).toEqual({ view: "calendar", when: "week" });
      expect(await PrefRow.query(evilCtx.pod)).toEqual([]);

      const tableInfos = booted.ctx.pod.tables();
      expect(tableInfos.map((t) => [t.reach, t.type, t.rows, t.indexes])).toEqual([
        ["device", "events/pref", 1, []],
        ["public", "ev/event", 3, ["start"]],
        ["self", "notes/draft", 2, ["rank"]],
      ]);

      const WindowedNotice = defineTable({
        type: "notice/post",
        reach: "public",
        schema: s.object({ text: s.string() }),
      });
      const wanted: unknown[] = [];
      const wantSpy = vi.spyOn(booted.ctx.store, "want").mockImplementation(async (q) => {
        wanted.push(q);
      });
      try {
        await WindowedNotice.query(appCtx.pod, { since: 1_000, until: 2_000 });
        expect(wanted).toEqual([{ to: CITY_A, type: "notice/post", since: 1_000, until: 2_000 }]);
        await WindowedNotice.query(appCtx.pod, { since: 1_000, until: 2_000 });
        await WindowedNotice.query(appCtx.pod, { since: 500, until: 1_000 });
        expect(wanted).toEqual([
          { to: CITY_A, type: "notice/post", since: 1_000, until: 2_000 },
          { to: CITY_A, type: "notice/post", since: 500, until: 1_000 },
        ]);
      } finally {
        wantSpy.mockRestore();
      }
    } finally {
      await booted.dispose();
    }
  });

  it("shards self table rows into per-row me/box keys with O(1) edit size, cold-device discovery, and legacy whole-table fallback", async () => {
    const bootTableDevice = async () => {
      let appCtx!: Context;
      const profile: Profile = {
        name: "test-pod-self-sharded",
        kind: "device",
        layers: [
          {
            source: "test",
            patches: [
              { op: "insert", row: { id: "keys", name: "@pol/device/keys", config: { sensitive: [] } } },
              { op: "insert", row: { id: "link", name: "@pol/device/link", config: { origin: NOWHERE } } },
              { op: "insert", row: { id: "data", name: "@pol/device/data", config: { space: "personal", keep: "memory" } } },
              { op: "insert", row: { id: "store", name: "@pol/device/store", config: { directory: NOWHERE, dev: true, keep: "memory" } } },
              { op: "insert", row: { id: "city", name: "@pol/device/city", config: { city: CITY_A, label: "City A" } } },
              {
                op: "insert",
                row: { id: "pod", name: "@pol/pod", config: { anchor: CITY_A }, intercept: { keys: { types: ["me/box"] } } },
              },
              {
                op: "insert",
                row: {
                  id: "@app/notes",
                  name: "test/notes-app",
                  intercept: { data: { read: ["notes/draft"], write: ["notes/draft"] } },
                },
              },
            ],
          },
        ],
      };
      const booted = await boot(profile, [], {
        modules: {
          ...deviceModules,
          "@pol/pod": async () => PodService,
          "test/notes-app": async () => ({
            name: "@app/notes",
            inject: ["pod"],
            apply(ctx: Context) {
              appCtx = facade(ctx);
            },
          }),
        },
      });
      booted.ctx.on("store/is-key", async (by, pub) => by === ALICE && pub === aliceId.signer.pub);
      booted.ctx.keys.load(aliceId);
      return { booted, ctx: booted.ctx, appCtx };
    };

    const dev1 = await bootTableDevice();
    const dev2 = await bootTableDevice();
    try {
      for (let i = 0; i < 12; i++) {
        await DraftRow.put(dev1.appCtx.pod, {
          key: `row-${i}`,
          body: { title: `Draft ${i}`, text: "x".repeat(260), rank: i },
        });
      }
      for (let rev = 1; rev <= 5; rev++) {
        await DraftRow.put(dev1.appCtx.pod, {
          key: "row-0",
          body: { title: `Draft 0 v${rev}`, text: "y".repeat(260), rank: 100 + rev },
        });
      }

      await vi.waitFor(async () => {
        const liveMeBox = await dev1.ctx.store.localQuery({ by: ALICE, type: "me/box" });
        expect(liveMeBox.length).toBeGreaterThanOrEqual(12);
      });

      const liveMeBox = await dev1.ctx.store.localQuery({ by: ALICE, type: "me/box" });
      for (const rec of liveMeBox) {
        const box = rec.body?.box;
        if (box instanceof Uint8Array) {
          expect(box.byteLength).toBe(12 + 1024 + 16);
        }
      }

      const legacySlotKey = await dev2.ctx.keys.slotOf("pod.table:notes/draft");
      const legacyBox = await dev2.ctx.keys.sealOwn(
        encode({
          v: 1,
          rows: {
            "legacy-row": {
              key: "legacy-row",
              cl: 1,
              at: 1_700_000_000_000,
              cols: { title: 1, text: 1, rank: 1 },
              body: { title: "Legacy Whole Table", text: "old", rank: 0 },
            },
          },
        }),
        utf8(`${ALICE}\nme/box\n${legacySlotKey}`),
      );
      const legacyBody = { v: 1, box: legacyBox };
      const legacyHeader = await signRecord(
        { by: ALICE, type: "me/box", key: legacySlotKey, at: 1_700_000_000_000, body: bodyCid(legacyBody) },
        aliceId.signer,
      );
      await dev2.ctx.store.accept(legacyHeader, legacyBody);
      for (const rec of await dev1.ctx.store.localQuery({ by: ALICE, type: "me/box", all: true })) {
        await dev2.ctx.store.accept(rec.header, rec.body);
      }

      const rowsOnColdDevice = await DraftRow.query(dev2.appCtx.pod, { where: { index: "rank", gte: 0 }, order: "asc" });
      expect(rowsOnColdDevice).toHaveLength(13);
      expect(rowsOnColdDevice[0]?.key).toBe("legacy-row");
      expect(rowsOnColdDevice.at(-1)?.body.title).toBe("Draft 0 v5");

      const legacyTombstone = await signRecord(
        {
          by: ALICE,
          type: "me/box",
          key: legacySlotKey,
          at: 1_700_000_000_500,
          prev: [recordCid(legacyHeader)],
          body: null,
        },
        aliceId.signer,
      );
      const dev3 = await bootTableDevice();
      try {
        const keeperHeader = await signRecord(
          { by: ALICE, type: "me/box", key: "other-slot-sharing-body", at: 1_700_000_000_100, body: bodyCid(legacyBody) },
          aliceId.signer,
        );
        await dev3.ctx.store.accept(keeperHeader, legacyBody);
        await dev3.ctx.store.accept(legacyHeader, legacyBody);
        await dev3.ctx.store.accept(legacyTombstone);
        for (const rec of await dev1.ctx.store.localQuery({ by: ALICE, type: "me/box", all: true })) {
          await dev3.ctx.store.accept(rec.header, rec.body);
        }
        const rowsAfterTombstone = await DraftRow.query(dev3.appCtx.pod, { where: { index: "rank", gte: 0 }, order: "asc" });
        expect(rowsAfterTombstone.map((r) => r.key)).not.toContain("legacy-row");
        expect(rowsAfterTombstone).toHaveLength(12);
      } finally {
        await dev3.booted.dispose();
      }
    } finally {
      await dev1.booted.dispose();
      await dev2.booted.dispose();
    }
  });

  it("converges across all replicas when an incoming me/box record lands in store mid-seal", async () => {
    const bootTableDevice = async () => {
      let appCtx!: Context;
      const profile: Profile = {
        name: "test-pod-self-race",
        kind: "device",
        layers: [
          {
            source: "test",
            patches: [
              { op: "insert", row: { id: "keys", name: "@pol/device/keys", config: { sensitive: [] } } },
              { op: "insert", row: { id: "link", name: "@pol/device/link", config: { origin: NOWHERE } } },
              { op: "insert", row: { id: "data", name: "@pol/device/data", config: { space: "personal", keep: "memory" } } },
              { op: "insert", row: { id: "store", name: "@pol/device/store", config: { directory: NOWHERE, dev: true, keep: "memory" } } },
              { op: "insert", row: { id: "city", name: "@pol/device/city", config: { city: CITY_A, label: "City A" } } },
              {
                op: "insert",
                row: { id: "pod", name: "@pol/pod", config: { anchor: CITY_A }, intercept: { keys: { types: ["me/box"] } } },
              },
              {
                op: "insert",
                row: {
                  id: "@app/notes",
                  name: "test/notes-app",
                  intercept: { data: { read: ["notes/draft"], write: ["notes/draft"] } },
                },
              },
            ],
          },
        ],
      };
      const booted = await boot(profile, [], {
        modules: {
          ...deviceModules,
          "@pol/pod": async () => PodService,
          "test/notes-app": async () => ({
            name: "@app/notes",
            inject: ["pod"],
            apply(ctx: Context) {
              appCtx = facade(ctx);
            },
          }),
        },
      });
      booted.ctx.on("store/is-key", async (by, pub) => by === ALICE && pub === aliceId.signer.pub);
      booted.ctx.keys.load(aliceId);
      return { booted, ctx: booted.ctx, appCtx };
    };

    const dev1 = await bootTableDevice();
    const dev2 = await bootTableDevice();
    const dev3 = await bootTableDevice();
    try {
      await DraftRow.put(dev1.appCtx.pod, {
        key: "n5",
        body: { title: "Note", text: "gamma", rank: 1 },
        at: 1_700_000_010_001,
      });
      await vi.waitFor(async () => {
        const held = await dev1.ctx.store.localQuery({ by: ALICE, type: "me/box", all: true });
        expect(held).toHaveLength(1);
      });
      const [c0] = await dev1.ctx.store.localQuery({ by: ALICE, type: "me/box", all: true });
      expect(c0).toBeDefined();

      const origSeal = dev2.ctx.keys.sealOwn.bind(dev2.ctx.keys);
      let injected = false;
      const sealSpy = vi.spyOn(dev2.ctx.keys, "sealOwn").mockImplementation(async (plain, bound) => {
        const sealed = await origSeal(plain, bound);
        if (!injected && c0) {
          injected = true;
          await dev2.ctx.store.accept(c0.header, c0.body);
        }
        return sealed;
      });
      try {
        await DraftRow.put(dev2.appCtx.pod, {
          key: "n5",
          body: { title: "Note", text: "delta", rank: 1 },
          at: 1_700_000_010_002,
        });
        await new Promise((r) => setTimeout(r, 40));
      } finally {
        sealSpy.mockRestore();
      }

      const allRecords = [
        ...(await dev1.ctx.store.localQuery({ by: ALICE, type: "me/box", all: true })),
        ...(await dev2.ctx.store.localQuery({ by: ALICE, type: "me/box", all: true })),
      ];
      for (const rec of allRecords) {
        await dev1.ctx.store.accept(rec.header, rec.body);
        await dev2.ctx.store.accept(rec.header, rec.body);
        await dev3.ctx.store.accept(rec.header, rec.body);
      }
      await new Promise((r) => setTimeout(r, 40));

      const r1 = await DraftRow.get(dev1.appCtx.pod, "n5");
      const r2 = await DraftRow.get(dev2.appCtx.pod, "n5");
      const r3 = await DraftRow.get(dev3.appCtx.pod, "n5");
      expect(r1?.body).toBeDefined();
      expect(r2?.body).toEqual(r1?.body);
      expect(r3?.body).toEqual(r1?.body);
    } finally {
      await dev1.booted.dispose();
      await dev2.booted.dispose();
      await dev3.booted.dispose();
    }
  });
});
