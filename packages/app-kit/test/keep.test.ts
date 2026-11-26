// Tests for `sameData`, `keepSame`, `keepFields`, `localReady`, `definePage`,
// and the dead-host local-first readiness + clean disposal gates.

import { bodyCid, Cid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { describe, expect, test } from "vitest";
import {
  type AppContext,
  cell,
  checkUnit,
  dayBounds,
  derive,
  EMPTY_PATHS,
  entriesOf,
  type HeldRecord,
  keepFields,
  keepSame,
  latest,
  localReady,
  newKey,
  PAGE_SERVICES,
  type PageService,
  type Paths,
  record,
  s,
  sameData,
  type Unit,
} from "../src/index.ts";
import { start } from "../src/testing.ts";
import { definePage, ui } from "../src/tree.ts";

const Notes = record("demo/note", s.object({ text: s.string(200) }));

interface DemoNote {
  readonly id: string;
  readonly text: string;
  readonly pending: boolean;
}

export function demoNotesUnit(city: string): Unit<Paths<HeldRecord>, readonly DemoNote[]> {
  return {
    key: `demo.notes:${city}`,
    reads: [{ to: city, type: "demo/note" }],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, rec) {
      if (rec.header.to !== city || rec.header.type !== "demo/note") return state;
      return latest(state, rec, (r) => r);
    },
    view(state) {
      return [...entriesOf(state)]
        .sort((a, b) => b.at - a.at || b.rawCid.compare(a.rawCid))
        .flatMap((e) => {
          const parsed = Notes.parse(e.value);
          return parsed ? [{ id: `${parsed.by}~${parsed.key}`, text: parsed.body.text, pending: parsed.pending }] : [];
        });
    },
  };
}

describe("sameData and keepFields (no JSON.stringify)", () => {
  test("distinguishes Cid instances, Uint8Arrays, NaN, Maps, Sets, and functions accurately", () => {
    const cidA = bodyCid({ n: 1 });
    const cidB = bodyCid({ n: 2 });
    const cidACopy = Cid.parse(cidA.toString());

    expect(sameData(cidA, cidACopy)).toBe(true);
    expect(sameData(cidA, cidB)).toBe(false);

    expect(sameData(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
    expect(sameData(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);

    expect(sameData(Number.NaN, Number.NaN)).toBe(true);
    expect(sameData(Number.NaN, null)).toBe(false);

    const fn1 = () => 1;
    const fn2 = () => 1;
    expect(sameData({ fn: fn1 }, { fn: fn1 })).toBe(true);
    expect(sameData({ fn: fn1 }, { fn: fn2 })).toBe(false);

    const map1 = new Map([
      ["a", { cid: cidA }],
      ["b", { cid: cidB }],
    ]);
    const map2 = new Map([
      ["b", { cid: cidB }],
      ["a", { cid: cidACopy }],
    ]);
    expect(sameData(map1, map2)).toBe(true);
    expect(keepSame(map1, map2)).toBe(map1);
  });

  test("keepFields preserves unchanged top-level property references and whole snapshot", () => {
    const base = { city: { id: "c1", name: "Pol" }, items: [{ id: "1", text: "a" }], count: 1 };
    const identical = keepFields(base, { city: { id: "c1", name: "Pol" }, items: [{ id: "1", text: "a" }], count: 1 });
    expect(identical).toBe(base);

    const partial = keepFields(base, { city: { id: "c1", name: "Pol" }, items: [{ id: "1", text: "b" }], count: 1 });
    expect(partial).not.toBe(base);
    expect(partial.city).toBe(base.city);
    expect(partial.items).not.toBe(base.items);

    expect(dayBounds(Date.UTC(2026, 10, 18, 12, 0), 0)).toEqual([Date.UTC(2026, 10, 18), Date.UTC(2026, 10, 19)]);
  });
});

describe("localReady and dead-host hangHost simulation", () => {
  test("localReady resolves immediately from local fold while slice.settled() hangs under hangHost", async () => {
    let sliceRef: ReturnType<AppContext<PageService>["projections"]["register"]> | undefined;
    const app = {
      name: "demo",
      inject: PAGE_SERVICES,
      grants: { keys: { types: ["demo/note"] } },
      apply(ctx: AppContext<PageService>) {
        const slice = ctx.projections.register(demoNotesUnit(ctx.city.now().did));
        sliceRef = slice;
        const board = derive([slice, slice.status], (notes, st) => ({ ready: st.ready, syncing: Boolean(st.syncing), notes }));
        ctx.views.show("demo", { sources: { board } });
      },
    };

    const device = start(app, { me: "did:zu:ada", offline: true, hangHost: true });
    device.seed("did:zu:ada", { type: "demo/note", key: "n1", to: "did:zu:city", body: { text: "离线笔记" } });
    await device.settle();

    if (!sliceRef) throw new Error("missing slice");
    // Under hangHost, initialSync never settles, so status.syncing stays true and settled() stays pending.
    expect(sliceRef.status.getSnapshot()).toEqual({ ready: true, syncing: true });
    let settledResolved = false;
    void sliceRef.settled().then(() => {
      settledResolved = true;
    });
    const local = await localReady(sliceRef);
    expect(local).toEqual([{ id: "did:zu:ada~n1", text: "离线笔记", pending: false }]);
    await device.settle();
    expect(settledResolved).toBe(false);

    device.dispose();
    expect(device.activeUnits()).toBe(0);
    expect(device.allShown()).toHaveLength(0);
  });

  test("anti-pattern app gating `read` on `ctx.garden.mine()` remains stuck `read: false` under hangHost", async () => {
    const brokenApp = {
      name: "broken",
      inject: [...PAGE_SERVICES, "garden"] as const,
      apply(ctx: AppContext<PageService | "garden">) {
        const readFlag = cell(false);
        void ctx.garden.mine().then(() => readFlag.set(true));
        const slice = ctx.projections.register(demoNotesUnit(ctx.city.now().did));
        const view = derive([slice, readFlag], (notes, isRead) => ({ read: isRead, notes }));
        ctx.views.show("broken", { sources: { view } });
      },
    };

    const device = start(brokenApp, { offline: true, hangHost: true });
    await device.settle();
    const model = device.model<{ sources: { view: { getSnapshot(): { read: boolean } } } }>("broken");
    expect(model.sources.view.getSnapshot().read).toBe(false);
    device.dispose();
  });

  test("demoNotesUnit satisfies checkUnit order-invariance", () => {
    const city = "did:zu:city";
    const mk = (key: string, at: number, body?: ValueMap): HeldRecord => {
      const header: Header = {
        $type: "record",
        v: 1,
        by: "did:zu:ada",
        to: city,
        type: "demo/note",
        key,
        at,
        prev: [],
        body: null,
        pub: "zpub",
        sig: new Uint8Array(64),
      };
      return { cid: recordCid(header), header, body };
    };
    const out = checkUnit(
      demoNotesUnit(city),
      [mk("a", 100, { text: "v1" }), mk("a", 200, { text: "v2" }), mk("b", 150, { text: "keep" })],
      [{ ...mk("x", 300, { text: "other" }), header: { ...mk("x", 300).header, type: "other/kind" } }],
    );
    expect(out.map((n) => n.text)).toEqual(["v2", "keep"]);
  });
});

describe("projection-driven definePage", () => {
  test("renders from pure registered units without store.watch and writes offline", async () => {
    const app = {
      name: "memo",
      inject: PAGE_SERVICES,
      grants: { keys: { types: ["demo/note"] } },
      apply(ctx: AppContext<PageService>) {
        definePage<{ draft: string }, { notes: readonly DemoNote[] }>(ctx, {
          state: { draft: "" },
          units: (reg, city) => ({
            notes: reg(demoNotesUnit(city)),
          }),
          render: (page) =>
            ui.page(
              { title: "便签" },
              ui.field(
                "内容",
                ui.input(page.state.draft, (draft) => page.set({ draft })),
              ),
              ui.button("保存", () =>
                page.run(async () => {
                  await Notes.put(ctx.store, {
                    key: newKey(ctx.clock.now(), page.state.draft),
                    to: page.city.did,
                    body: { text: page.state.draft },
                  });
                  page.set({ draft: "" });
                }),
              ),
              page.slices.notes.length === 0 ? ui.empty("还没有便签") : ui.list(...page.slices.notes.map((n) => ui.row({ title: n.text }))),
            ),
        });
      },
    };

    const device = start(app, { offline: true, hangHost: true });
    await device.open();
    expect(await device.text()).toContain("还没有便签");

    await device.fill("内容", "断网便签");
    await device.click("保存");
    expect(await device.text()).toContain("断网便签");

    device.dispose();
    expect(device.activeUnits()).toBe(0);
  });
});
