// @vitest-environment happy-dom
//
// People's names as every view shows them (service.ts nameOf): their own card,
// else the card the city keeps from their V0.2 identity (kinds/v02.ts), else
// their garden name, else the short form; asked again when a card arrives.
// Drawn through 布告栏's view, whose notices name their signers; a notice the
// city keeps from V0.2 carries the mark and no 撤回.

import { standIn } from "@pol/app-kit";
import type { BoardNotice, BulletinBoard } from "@pol/app-kit/views/bulletin";
import { guarded } from "@pol/boot/sandbox";
import { ViewService } from "@pol/device";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { type Place, UiService } from "../src/index.ts";
import * as locale from "../src/locale.ts";
import * as renderer from "../src/renderer.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const CITY = "did:zu:city";
const A = "a".repeat(64);
const B = "b".repeat(64);
const E = "e".repeat(64);
const X = "did:zu:xupgraded";
const C = "did:zu:carded";
const D = "did:zu:gardened";

interface Row {
  type: string;
  by: string;
  key: string;
  body: Record<string, unknown>;
  at: number;
}

let root: Context;
afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

/** A reading exactly as the contract says (its type the record's with `v02-` before it), signed by the city. */
const archived = (type: string, key: string, author: string, body: Record<string, unknown>, id: string): Row => ({
  type: `v02-${type}`,
  by: CITY,
  key: `as-${id}`,
  at: 10,
  body: { type, key, author, at: 5, body: { ...body, v02: { id, at: 5 } }, from: [id] },
});
const card = (name: string) => ({ name, bio: "", links: [] });

function storeOf(rows: Row[]) {
  const watchers = new Set<{ type?: string; fn: () => void }>();
  /** The type of each query made. */
  const asked: string[] = [];
  return {
    rows,
    asked,
    add(row: Row) {
      rows.push(row);
      for (const w of watchers) if (w.type === undefined || w.type === row.type) w.fn();
    },
    async query(q: { type?: string; by?: string; to?: string; key?: string }) {
      asked.push(q.type ?? "");
      return rows
        .filter(
          (r) =>
            (q.type === undefined || r.type === q.type) &&
            (q.by === undefined || r.by === q.by) &&
            (q.key === undefined || r.key === q.key) &&
            (q.to === undefined || q.to === CITY),
        )
        .map((r, i) => ({ cid: { toString: () => `cid-${r.type}-${r.key}-${i}` }, header: { ...r, to: CITY }, body: r.body }));
    },
    watch(q: { type?: string }, fn: () => void) {
      const w = { ...(q.type === undefined ? {} : { type: q.type }), fn };
      watchers.add(w);
      return () => void watchers.delete(w);
    },
  };
}

function board(notices: BoardNotice[]): BulletinBoard {
  return {
    me: "did:zu:me",
    city: () => ({ id: CITY, name: "测试城" }),
    can: () => true,
    programs: () => [],
    load: () => {},
    count: () => 1,
    notices: () => notices,
    today: () => ({ from: 0, to: 1, events: [], joined: 0, posted: 0 }),
    watch: () => () => {},
    post: async () => true,
    takeDown: async () => true,
  };
}
const notice = (by: string, i: number, more: Partial<BoardNotice> = {}): BoardNotice => ({
  id: `${by}~${i}`,
  by,
  at: Date.UTC(2026, 10, 18, 4, i),
  body: { text: `告示${i}` },
  pending: false,
  ...more,
});
const place = (): Place => ({ path: "", go: () => {}, to: () => {}, home: () => {} });

test("a name is the person's own card, then their V0.2 card, then their garden name, then the short form, and the city is its name; a new card is shown at once", async () => {
  const store = storeOf([
    archived("site/card", "card", A, card("老阿"), "c-a"),
    archived("site/card", "card", B, card("老贝"), "c-b"),
    { type: "v02/link", by: CITY, key: B, at: 20, body: { id: B, did: X } },
    { type: "site/card", by: C, key: "card", at: 30, body: card("小丙") },
  ]);
  root = new Context();
  for (const name of ["store", "city", "garden"]) root.provide(name);
  root.set("store", store);
  root.set("city", {
    now: () => ({
      did: CITY,
      label: "测试城",
      me: "did:zu:me",
      resident: true,
      roles: ["coordinator"],
      residents: [],
      holders: { coordinator: [], curator: [], inviter: [] },
      loaded: true,
    }),
  });
  root.set("garden", { of: async (did: string) => ({ name: did === D || did === X ? `garden-${did.slice(-4)}` : null }) });
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  await root.plugin(UiService);
  const api = board([
    notice(standIn(A), 1, { archived: true }),
    notice(X, 2),
    notice(C, 3),
    notice(D, 4),
    notice(standIn(E), 5, { archived: true }),
    // The city signs too (an admission in an open city): it is called by its name.
    notice(CITY, 6),
  ]);
  await root.plugin(guarded({ inject: ["views"], apply: (ctx: Context) => void ctx.views.show("bulletin", api) }, "bulletin"));
  const box = root.ui.surface("bulletin", place()) as HTMLElement;
  document.body.append(box);
  const who = () => [...box.querySelectorAll(".bb-note footer > span:first-child")].map((s) => (s.textContent ?? "").split(" · ")[0]);
  await vi.waitFor(() => expect(who()).toEqual(["老阿", "老贝", "小丙", "garden-ened", "…eeeeee", "测试城"]), { timeout: 3000 });
  // Of what the city keeps from V0.2, a name asks for the cards and the links alone: no event's or recording's reading.
  expect([...new Set(store.asked.filter((type) => type.startsWith("v02")))].sort()).toEqual(["v02-site/card", "v02/link"]);

  // The notices the city keeps from V0.2 carry the mark and no 撤回; the others can be taken down.
  const notes = [...box.querySelectorAll(".bb-note")];
  expect(notes.map((n) => n.querySelector(".chip")?.textContent ?? "")).toEqual(["旧版", "", "", "", "旧版", ""]);
  expect(notes.map((n) => n.querySelector(".bb-off") !== null)).toEqual([false, true, true, true, false, true]);

  // The person who continues B signs a card of their own: their name changes on the page without anything else.
  store.add({ type: "site/card", by: X, key: "card", at: 40, body: card("贝贝") });
  await vi.waitFor(() => expect(who()[1]).toBe("贝贝"), { timeout: 5000 });
});
