// Tests for `defineApp` (shipped model builder) and projection-driven `definePage`
// (resident data-tree page builder): verifies pure synchronous derivation,
// reference preservation, offline pending writes, and zero imperative reloads.

import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { describe, expect, test } from "vitest";
import {
  type AppContext,
  checkUnit,
  declareTypes,
  defineApp,
  EMPTY_PATHS,
  entriesOf,
  type HeldRecord,
  latest,
  newKey,
  PAGE_SERVICES,
  type PageService,
  type Paths,
  record,
  type Source,
  s,
  type Unit,
} from "../src/index.ts";
import { start } from "../src/testing.ts";
import { definePage, ui } from "../src/tree.ts";

const NoteSchema = s.object({ text: s.string(200) });
const Notes = record("demo/note", NoteSchema);

interface NoteRow {
  readonly key: string;
  readonly by: string;
  readonly text: string;
  readonly pending: boolean;
}

function demoNotesUnit(city: string): Unit<Paths<string>, readonly NoteRow[]> {
  return {
    key: `demo.notes:${city}`,
    reads: [{ to: city, type: Notes.type }],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, rec: HeldRecord) {
      if (rec.header.to !== city || rec.header.type !== Notes.type) return state;
      return latest(state, rec, (r) => (r.body && NoteSchema.is(r.body) ? r.body.text : undefined));
    },
    view: (state) =>
      [...entriesOf(state)].sort((a, b) => b.at - a.at).map((e) => ({ key: e.key, by: e.by, text: e.value, pending: e.pending })),
  };
}

describe("defineApp", () => {
  test("derives synchronous local views, preserves unchanged references, and works offline while host services hang", async () => {
    interface DemoView {
      readonly cityDid: string;
      readonly items: readonly NoteRow[];
      readonly tags: readonly string[];
    }
    interface DemoModel {
      readonly sources: { readonly view: Source<DemoView> };
      add(text: string): Promise<void>;
    }

    const app = defineApp({
      name: "demo",
      types: declareTypes([{ type: "demo/note", word: "便签", reach: "public", growth: "state" }]),
      optional: ["svc.ai"],
      grants: { keys: { types: ["demo/note"] } },
      units: (reg, city) => ({ notes: reg(demoNotesUnit(city)) }),
      sources: {
        view: {
          initial: { cityDid: "", items: [], tags: ["fixed"] },
          derive: ({ notes }, { city }) => ({
            cityDid: city.did,
            items: notes,
            tags: ["fixed"],
          }),
        },
      },
      actions: (ctx, { city }) => ({
        async add(text: string) {
          await Notes.put(ctx.store, { key: newKey(ctx.clock.now(), text), to: city().did, body: { text } });
        },
      }),
    });

    const device = start(app, {
      offline: true,
      services: { ai: () => new Promise(() => {}) },
    });
    const model = device.model<DemoModel>("demo");
    await device.settle();

    const first = model.sources.view.getSnapshot();
    expect(first.cityDid).toBe("did:zu:city");
    expect(first.items).toEqual([]);

    await model.add("离线写入");
    const second = model.sources.view.getSnapshot();
    expect(second.items).toMatchObject([{ text: "离线写入", pending: true }]);
    // Unchanged top-level array keeps its exact reference via keepUnchanged.
    expect(second.tags).toBe(first.tags);

    device.online(true);
    await device.settle();
    expect(model.sources.view.getSnapshot().items).toMatchObject([{ text: "离线写入", pending: false }]);

    expect(device.activeUnits()).toBe(1);
    device.dispose();
    expect(device.activeUnits()).toBe(0);
    expect(device.allShown()).toEqual([]);
  });

  test("hangHost exposes anti-pattern apps that gate readiness on host calls", async () => {
    const badApp = {
      name: "bad",
      inject: { required: [...PAGE_SERVICES, "garden"], optional: ["svc.ai"] } as const,
      apply(ctx: AppContext<PageService | "garden", "svc.ai">) {
        let hostChecked = false;
        void ctx.garden.mine().then(() => {
          hostChecked = true;
        });
        const slice = ctx.projections.register(demoNotesUnit(ctx.city.now().did));
        ctx.views.show("bad", {
          sources: {
            site: {
              getSnapshot: () => ({ read: slice.status.getSnapshot().ready && hostChecked }),
              subscribe: slice.status.subscribe,
            },
          },
        });
      },
    };
    const device = start(badApp, { hangHost: true, offline: true });
    await device.settle();
    const model = device.model<{ readonly sources: { readonly site: Source<{ readonly read: boolean }> } }>("bad");
    // Because garden.mine() hangs under hangHost, `read` remains stuck false—caught by check:market's dead-host gate.
    expect(model.sources.site.getSnapshot().read).toBe(false);
    device.dispose();
    expect(device.activeUnits()).toBe(0);
  });

  test("demoNotesUnit satisfies checkUnit order-invariance", () => {
    const city = "did:zu:city";
    const mk = (key: string, at: number, type: string, body?: ValueMap): HeldRecord => {
      const header: Header = {
        $type: "record",
        v: 1,
        by: "did:zu:me",
        to: city,
        type,
        key,
        at,
        prev: [],
        body: body === undefined ? null : bodyCid(body),
        pub: "zpub",
        sig: new Uint8Array(64),
      };
      return { cid: recordCid(header), header, body };
    };
    const out = checkUnit(
      demoNotesUnit(city),
      [mk("a", 10, "demo/note", { text: "v1" }), mk("a", 20, "demo/note", { text: "v2" })],
      [mk("x", 30, "other/type", { text: "no" })],
    );
    expect(out.map((r) => r.text)).toEqual(["v2"]);
  });
});

describe("projection-driven definePage", () => {
  test("renders resident data-tree pages from pure units offline without imperative reload", async () => {
    const residentApp = {
      name: "memo",
      inject: PAGE_SERVICES,
      grants: { keys: { types: ["demo/note"] } },
      apply(ctx: AppContext<PageService>) {
        definePage(ctx, {
          state: { draft: "" },
          units: (reg, city) => ({ notes: reg(demoNotesUnit(city)) }),
          render: (page) =>
            ui.page(
              { title: "便签" },
              ui.field(
                "写一条",
                ui.input(page.state.draft, (draft) => page.set({ draft })),
              ),
              ui.button("保存", () =>
                page.run(async () => {
                  await Notes.put(ctx.store, {
                    key: newKey(ctx.clock.now(), page.state.draft),
                    to: page.city.did,
                    body: { text: page.state.draft.trim() },
                  });
                  page.set({ draft: "" });
                }),
              ),
              ui.list(...page.slices.notes.map((n) => ui.row({ title: `${n.text}${n.pending ? "·待送" : ""}` }))),
            ),
        });
      },
    };

    const device = start(residentApp, { offline: true });
    await device.open();
    await device.fill("写一条", "社区离线记录");
    await device.click("保存");
    expect(await device.text()).toContain("社区离线记录·待送");

    device.online(true);
    expect(await device.text()).toContain("社区离线记录");
    expect(await device.text()).not.toContain("·待送");
  });
});
