import { standIn } from "@pol/app-kit";
import { ProjectionService } from "@pol/device";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { NameService } from "../src/index.ts";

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
});

const archived = (type: string, key: string, author: string, body: Record<string, unknown>, id: string): Row => ({
  type,
  by: CITY,
  key: `as-${id}`,
  at: 10,
  body: { ...body, v02: { id, at: 5, by: author, key, from: [id] } },
});
const card = (name: string) => ({ name, bio: "", links: [] });

function storeOf(ctx: Context, rows: Row[]) {
  const asked: string[] = [];
  return {
    asked,
    add(row: Row) {
      rows.push(row);
      ctx.emit("store/batch", [{ ...row, to: CITY } as never]);
    },
    async query(q: { type?: string; by?: string; to?: string; key?: string }) {
      asked.push(q.by === CITY ? `city:${q.type ?? ""}` : (q.type ?? ""));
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
  };
}

async function device(rows: Row[]) {
  root = new Context();
  const store = storeOf(root, rows);
  for (const name of ["store", "city", "garden"]) root.provide(name);
  root.set("store", store);
  root.set("city", { now: () => ({ did: CITY, label: "测试城" }) });
  root.set("garden", { of: async (did: string) => ({ name: did === D || did === X ? `garden-${did.slice(-4)}` : null }) });
  await root.use(ProjectionService);
  await root.use(NameService);
  const changed: string[] = [];
  root.on("names/changed", (did) => void changed.push(did));
  return { store, names: root.names, changed };
}

test("a name is the person's own card, then their V0.2 card, then their garden name, else none; the city is its name", async () => {
  const { store, names, changed } = await device([
    archived("site/card", "card", A, card("老阿"), "c-a"),
    archived("site/card", "card", B, card("老贝"), "c-b"),
    { type: "v02/link", by: CITY, key: B, at: 20, body: { id: B, did: X } },
    { type: "site/card", by: C, key: "card", at: 30, body: card("小丙") },
  ]);
  const people = [standIn(A), X, C, D, standIn(E)];
  expect(people.map((did) => names.of(did))).toEqual([undefined, undefined, undefined, undefined, undefined]);
  expect(names.of(CITY)).toBe("测试城");
  await vi.waitFor(() => expect(people.map((did) => names.of(did))).toEqual(["老阿", "老贝", "小丙", "garden-ened", undefined]));
  expect([...changed].sort()).toEqual([standIn(A), X, C, D].sort());
  expect([...new Set(store.asked)].sort()).toEqual(["city/invite", "city/role", "garden/name", "site/card", "v02/link"]);
});

test("a card that arrives is looked up again: the old name stands meanwhile, and only the name that changed is told", async () => {
  const { store, names, changed } = await device([
    archived("site/card", "card", B, card("老贝"), "c-b"),
    { type: "v02/link", by: CITY, key: B, at: 20, body: { id: B, did: X } },
  ]);
  names.of(X);
  names.of(D);
  await vi.waitFor(() => expect(names.of(X)).toBe("老贝"));
  changed.length = 0;
  store.add({ type: "site/card", by: X, key: "card", at: 40, body: card("贝贝") });
  expect(names.of(X)).toBe("老贝");
  await vi.waitFor(() => expect(names.of(X)).toBe("贝贝"));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(changed).toEqual([X]);
});

test("handle and known resolve local garden/name records for both residents and visitors, and plain names pass through", async () => {
  const VISITOR = "did:zu:visitor";
  const { names } = await device([
    { type: "site/card", by: C, key: "card", at: 10, body: card("小丙") },
    { type: "garden/name", by: C, key: "bing", at: 12, body: {} },
    { type: "garden/name", by: VISITOR, key: "maya", at: 15, body: {} },
    { type: "garden/name", by: D, key: "maya", at: 20, body: {} },
  ]);
  expect(names.of("清迈老城茶馆")).toBe("清迈老城茶馆");
  expect(names.handle(C)).toBeUndefined();
  expect(names.handle(VISITOR)).toBeUndefined();
  expect(names.known()).toEqual([]);
  await vi.waitFor(() => expect(names.handle(C)).toBe("bing"));
  await vi.waitFor(() => expect(names.handle(VISITOR)).toBe("maya"));
  await vi.waitFor(() => expect(names.known()).toEqual([C, VISITOR].sort()));
  expect(names.handle(D)).toBeUndefined();
  await vi.waitFor(() => expect(names.of(VISITOR)).toBe("maya"));
  expect(names.nickname(VISITOR)).toBeUndefined();
  expect(names.nickname(C)).toBe("小丙");
  await vi.waitFor(() => expect(names.didOfHandle("bing")).toBe(C));
  expect(names.didOfHandle("@MAYA")).toBe(VISITOR);
  expect(names.didOfHandle("unknown-person")).toBeUndefined();
  expect(names.settled()).toBe(true);
});

test("nickname and avatar distinguish card profile from garden handle and update when site/card changes", async () => {
  const { store, names, changed } = await device([
    archived("site/card", "card", B, { ...card("老贝"), avatar: { style: "notionists", seed: "OldB" } }, "c-b"),
    { type: "v02/link", by: CITY, key: B, at: 20, body: { id: B, did: X } },
    { type: "garden/name", by: D, key: "dana", at: 15, body: {} },
  ]);
  expect(names.nickname(X)).toBeUndefined();
  expect(names.avatar(X)).toBeUndefined();
  expect(names.nickname(D)).toBeUndefined();
  await vi.waitFor(() => expect(names.nickname(X)).toBe("老贝"));
  await vi.waitFor(() => expect(names.avatar(X)).toEqual({ style: "notionists", seed: "OldB" }));
  await vi.waitFor(() => expect(names.of(D)).toBe("dana"));
  expect(names.nickname(D)).toBeUndefined();

  changed.length = 0;
  store.add({
    type: "site/card",
    by: D,
    key: "card",
    at: 50,
    body: { name: "", bio: "", links: [], avatar: { file: { hash: "bafkreidana", mime: "image/png", size: 99 } } },
  });
  await vi.waitFor(() => expect(names.avatar(D)).toEqual({ file: { hash: "bafkreidana", mime: "image/png", size: 99 } }));
  expect(names.of(D)).toBe("dana");
  expect(names.nickname(D)).toBeUndefined();
  expect(changed).toContain(D);

  store.add({ type: "site/card", by: X, key: "card", at: 60, body: { name: "新贝", bio: "", links: [] } });
  await vi.waitFor(() => expect(names.nickname(X)).toBe("新贝"));
  await vi.waitFor(() => expect(names.avatar(X)).toBeUndefined());
});

test("triggers background store.want once per city for all NAMED_BY types while keeping 0ms localOnly projection reads", async () => {
  root = new Context();
  const wanted: { to?: string; type?: string }[] = [];
  let activeCity = CITY;
  const baseStore = storeOf(root, [{ type: "site/card", by: C, key: "card", at: 30, body: card("Cara") }]);
  const storeWithWant = {
    ...baseStore,
    async localQuery(q: { type?: string; by?: string; to?: string; key?: string }) {
      return baseStore.query(q);
    },
    async want(q: { to?: string; type?: string }) {
      wanted.push(q);
    },
  };
  for (const name of ["store", "city", "garden"]) root.provide(name);
  root.set("store", storeWithWant);
  root.set("city", { now: () => ({ did: activeCity, label: "City One" }) });
  root.set("garden", { of: async () => ({ name: null }) });
  await root.use(ProjectionService);
  await root.use(NameService);

  expect(root.names.of(C)).toBeUndefined();
  await vi.waitFor(() => expect(root.names.of(C)).toBe("Cara"));
  expect(wanted.map((q) => `${q.to}:${q.type}`).sort()).toEqual([
    `${CITY}:city/invite`,
    `${CITY}:city/role`,
    `${CITY}:garden/name`,
    `${CITY}:site/card`,
    `${CITY}:v02/link`,
  ]);

  root.names.nickname(C);
  root.names.handle(C);
  expect(wanted).toHaveLength(5);

  activeCity = "did:zu:city2";
  root.names.of(C);
  expect(wanted).toHaveLength(10);
});
