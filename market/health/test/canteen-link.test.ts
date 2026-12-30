import { describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { CONNECTOR, PARSER } from "../src/client/lib/health/canteen/decode.ts";
import { canteenProvider, canteenSite } from "../src/client/lib/health/canteen/provider.ts";
import { createLink } from "../src/client/lib/health/cloud/link.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { createCanteen } from "../src/client/meals/canteen.ts";
import { CLIENT, type FakeCanteen, fakeCanteen } from "./canteen-fake.ts";
import { freshDb } from "./sqlite.ts";

const BASE = "https://canteen.example.test/canteen";
const DAY = 86_400_000;

function rig(o: { fake?: FakeCanteen; store?: Map<string, unknown>; bend?: (res: Response, url: string) => Promise<Response> } = {}) {
  const fake = o.fake ?? fakeCanteen(BASE);
  const store = o.store ?? new Map<string, unknown>();
  const db = freshDb();
  seedMetrics(db);
  let now = Date.now();
  const h = createHandlers(db, { now: () => now });
  const left: string[] = [];
  const make = () => {
    const link = createLink(canteenProvider({ base: BASE, client: CLIENT }), {
      scratch: { get: async (k) => store.get(k), set: async (k, v) => void (v === undefined ? store.delete(k) : store.set(k, v)) },
      box: { seal: async (v) => JSON.stringify(v), open: async (b) => JSON.parse(String(b)) },
      net: {
        base: BASE,
        fetch: (async (url: string, init?: RequestInit) => {
          const res = await fake.handle(new Request(url, init));
          return o.bend ? o.bend(res, url) : res;
        }) as typeof fetch,
      },
      importRows: async (userId, got) => {
        if (got.account !== userId) throw new Error("another member");
        return h.importMeals({
          source: { connector: CONNECTOR, externalId: userId, name: "Healthy Living" },
          parser: PARSER,
          asOf: got.asOf,
          meals: got.meals,
        });
      },
      others: async (userId) => {
        const held = h.mealAccounts();
        return held.length > 0 && !held.includes(userId);
      },
      redirect: "https://app.example.test/health/healthyliving",
      now: () => now,
      tz: () => 420,
    });
    return { link, canteen: createCanteen(link, CLIENT, (url) => void left.push(url)) };
  };
  const { link, canteen } = make();
  const connect = async (member: Parameters<FakeCanteen["approve"]>[1]) => {
    await canteen.start();
    return canteen.finish(new URL(fake.approve(left.at(-1) ?? "", member)).searchParams);
  };
  const erase = async () => void h.eraseSource({ connector: CONNECTOR });
  const later = (ms: number) => {
    now += ms;
  };
  return { fake, h, link, canteen, connect, erase, later, left, make, meals: () => h.meals({}).length };
}

const asks = (f: FakeCanteen) => f.asked.filter((x) => x.includes("/health/log"));

describe("canteen connection", () => {
  it("is off until both the address and the client are set", () => {
    expect(canteenSite({})).toBeNull();
    expect(canteenSite({ VITE_CANTEEN_URL: BASE })).toBeNull();
    expect(canteenSite({ VITE_CANTEEN_URL: "http://canteen.example.test", VITE_CANTEEN_CLIENT: "c" })).toBeNull();
    expect(canteenSite({ VITE_CANTEEN_URL: `${BASE}/`, VITE_CANTEEN_CLIENT: "c" })).toEqual({ base: BASE, client: "c" });
  });

  it("asks with PKCE and brings in a year of meals the first time, then a month", async () => {
    const r = rig();
    expect(await r.connect("member-a")).toBe(true);
    const asked = new URL(r.left[0] ?? "");
    expect(asked.searchParams.get("code_challenge_method")).toBe("S256");
    expect(asked.searchParams.get("scope")).toBe("nutrition:read");
    expect(await r.canteen.sync()).toBe(true);
    expect(r.meals()).toBeGreaterThan(30);
    expect(r.canteen.view()).toMatchObject({ busy: false, fail: null, status: { state: "connected", name: "A***a" } });
    expect(asks(r.fake)[0]).toContain("days=365");
    const had = r.meals();
    r.later(20 * 60_000);
    await r.canteen.sync();
    expect(asks(r.fake).at(-1)).toMatch(/days=3[12]/);
    expect(r.meals()).toBe(had);
    r.later(100 * DAY);
    await r.canteen.sync();
    expect(Number(/days=(\d+)/.exec(asks(r.fake).at(-1) ?? "")?.[1])).toBeGreaterThanOrEqual(100);
  });

  it("refuses an answer from another issuer", async () => {
    const r = rig();
    await r.canteen.start();
    const q = new URL(r.fake.approve(r.left[0] ?? "", "member-a")).searchParams;
    q.set("iss", "https://elsewhere.example.test");
    expect(await r.canteen.finish(q)).toBe(false);
    expect(r.canteen.view()).toMatchObject({ fail: "state", status: { state: "none" } });
  });

  it("keeps a working connection when the member starts again and declines", async () => {
    const r = rig();
    await r.connect("member-a");
    expect(await r.connect(null)).toBe(false);
    expect(r.canteen.view()).toMatchObject({ fail: "denied", status: { state: "connected" } });
    expect(await r.canteen.sync(true)).toBe(true);
  });

  it("says a new member is connected with nothing to show", async () => {
    const r = rig();
    await r.connect("member-new");
    expect(await r.canteen.sync()).toBe(false);
    expect(r.canteen.view()).toMatchObject({ fail: null, status: { state: "connected", name: "N***w" } });
    expect(r.canteen.view().status?.lastSync).toBeTypeOf("number");
  });

  it("does not move the last update when a page cannot be read or names someone else", async () => {
    for (const change of [{ orders: "broken" }, { member_id: "member-b" }]) {
      let bad = true;
      const r = rig({
        bend: async (res, url) => (bad && url.includes("/health/log") ? Response.json({ ...(await res.json()), ...change }) : res),
      });
      await r.connect("member-a");
      expect(await r.canteen.sync()).toBe(false);
      expect(r.canteen.view().fail).toBe("server");
      expect(r.canteen.view().status?.lastSync ?? null).toBeNull();
      expect(r.meals()).toBe(0);
      bad = false;
      expect(await r.canteen.sync()).toBe(true);
      expect(asks(r.fake).at(-1)).toContain("days=365");
    }
  });

  it("holds another member's meals until accepted, across a reload, and does not ask twice", async () => {
    const store = new Map<string, unknown>();
    const r = rig({ store });
    await r.connect("member-a");
    await r.canteen.sync();
    const had = r.meals();
    await r.canteen.stop();
    await r.connect("member-b");
    expect(await r.canteen.sync()).toBe(false);
    expect(r.canteen.view().status?.state).toBe("held");
    expect(r.meals()).toBe(had);
    const again = r.make().canteen;
    await again.load();
    expect(again.view().status?.state).toBe("held");
    expect(await again.sync()).toBe(false);
    expect(await again.accept()).toBe(true);
    expect(r.meals()).toBeGreaterThan(had);
    r.later(DAY);
    await again.sync();
    expect(again.view()).toMatchObject({ fail: null, status: { state: "connected" } });
  });

  it("asks to connect again once access is withdrawn, and recovers", async () => {
    const r = rig();
    await r.connect("member-a");
    await r.canteen.sync();
    r.fake.expireAll();
    r.later(2 * DAY);
    await r.canteen.sync();
    expect(r.canteen.view()).toMatchObject({ fail: null, status: { state: "reauth", name: "A***a" } });
    await r.connect("member-a");
    await r.canteen.sync(true);
    expect(r.canteen.view().status?.state).toBe("connected");
  });

  it("keeps meals on a plain disconnect and ends only this device's access", async () => {
    const r = rig();
    await r.connect("member-a");
    await r.canteen.sync();
    const other = rig({ fake: r.fake });
    await other.connect("member-a");
    expect(r.fake.live()).toBe(2);
    expect(await r.canteen.stop()).toBe(true);
    expect(r.fake.live()).toBe(1);
    expect(r.meals()).toBeGreaterThan(0);
    expect(r.canteen.view().status?.state).toBe("none");
  });

  it("deletes on every device: other connections end first, then the meals go", async () => {
    const r = rig();
    await r.connect("member-a");
    await r.canteen.sync();
    const other = rig({ fake: r.fake });
    await other.connect("member-a");
    expect(await r.canteen.stop(r.erase)).toBe(true);
    expect([r.fake.live(), r.meals()]).toEqual([0, 0]);
    await other.canteen.sync(true);
    expect(other.canteen.view().status?.state).toBe("reauth");
  });

  it("deletes nothing when the canteen is down or this device's access has already ended", async () => {
    const r = rig();
    await r.connect("member-a");
    await r.canteen.sync();
    const had = r.meals();
    r.fake.down = true;
    expect(await r.canteen.stop(r.erase)).toBe(false);
    expect([r.meals(), r.canteen.view().status?.state]).toEqual([had, "connected"]);
    r.fake.down = false;
    r.fake.expireAll();
    expect(await r.canteen.stop(r.erase)).toBe(false);
    expect([r.meals(), r.canteen.view().status?.state]).toEqual([had, "reauth"]);
    expect(await r.canteen.stop(r.erase)).toBe(true);
    expect([r.meals(), r.canteen.view().status?.state]).toEqual([0, "none"]);
  });

  it("leaves no meals behind when a delete lands during an update", async () => {
    let open: () => void = () => {};
    const gate = new Promise<void>((r) => {
      open = r;
    });
    let hold = false;
    const r = rig({
      bend: async (res, url) => {
        if (hold && url.includes("/health/log")) await gate;
        return res;
      },
    });
    await r.connect("member-a");
    hold = true;
    const pulling = r.canteen.sync();
    const stopping = r.canteen.stop(r.erase);
    open();
    await Promise.all([pulling, stopping]);
    expect([r.meals(), r.fake.live()]).toEqual([0, 0]);
    expect(r.canteen.view()).toMatchObject({ busy: false, fail: null, status: { state: "none" } });
  });
});
