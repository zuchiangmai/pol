// 护照 end to end: a host from the dev profile operating a city whose
// coordinators admit (its first coordinator appointed by the operator), and a
// device from the shipped profile with the passport. A coordinator opens an
// invitation; another person takes its link through `ctx.passport.joinWith`,
// which signs nothing and holds it on the city's page as 待领签证; pressing
// 领取签证 signs the join that carries it, and the city admits them. A
// visitor's 申请加入 signs one join, and the visa says 待准入 until a
// coordinator admits it.

import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PassportApi, VisaPage } from "@pol/app-kit/views/passport";
import { type App, boot, type Layer } from "@pol/boot";
import { profiles } from "@pol/cli";
import { deviceModules, type RecordClient, readCity, type View, type ViewElement } from "@pol/device";
import {
  base64urlEncode,
  bodyCid,
  createGenesis,
  encode,
  type Header,
  INVITE_TYPE,
  type PlcOperation,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  secretKeySigner,
  sha256,
  signRecord,
  submitOperation,
  toHex,
} from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { CODE_MS, checkCode, PASSPORT_TYPE } from "../src/check.ts";
import { inBooklet, waitsIn } from "../src/index.ts";
import { invitationLink } from "../src/invite.ts";

let dir: string;
let host: App;
let device: App;
let city: string;
let origin: string;
let directory: string;

type Person = { did: string; signer: ReturnType<typeof secretKeySigner>; op: PlcOperation };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

async function granted<T>(types: readonly string[], fn: (store: RecordClient) => Promise<T>): Promise<T> {
  let out!: Promise<T>;
  await device.ctx.intercept("keys", { types }).plugin({
    name: "tester",
    inject: ["store"],
    apply(ctx: Context) {
      out = fn(ctx.store);
    },
  });
  return out;
}

const store = (): RecordClient => device.ctx.get("store") as RecordClient;

/** A person whose DID exists before the host starts, so the operator can appoint them. */
async function person(): Promise<Person> {
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  return { did, signer, op };
}

function text(view: View): string {
  if (Array.isArray(view)) return (view as readonly View[]).map(text).join(" ");
  if (typeof view === "string" || typeof view === "number") return String(view);
  if (view !== null && typeof view === "object") return text((view as ViewElement).children as View);
  return "";
}

/** The first element whose own text is `label`. */
function find(view: View, label: string): ViewElement | undefined {
  if (Array.isArray(view)) {
    for (const child of view as readonly View[]) {
      const hit = find(child, label);
      if (hit) return hit;
    }
    return undefined;
  }
  if (view === null || typeof view !== "object") return undefined;
  const el = view as ViewElement;
  if (el.children.some((c) => c === label)) return el;
  return find(el.children as View, label);
}

const page = (): View => (device.ctx.get("views")?.draw("passport.page") ?? []).map((d) => d.view);

async function start(appoint: string[]): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), "pol-passport-"));
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  origin = `http://127.0.0.1:${hostPort}`;
  directory = `http://127.0.0.1:${dirPort}`;
  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1" } },
        { op: "config", id: "http", config: { port: hostPort, hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: dir, directory, dev: true } },
        { op: "config", id: "records", config: { data: dir } },
        {
          op: "config",
          id: "cities",
          config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "manual", appoint },
        },
      ],
    },
  ]);
  city = host.ctx.get("cities")?.city() as string;
  const layer: Layer = {
    source: "test",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "disabled", id: "host", disabled: true },
      { op: "disabled", id: "confirm", disabled: true },
      { op: "disabled", id: "app-push", disabled: true },
      { op: "disabled", id: "app-workshop", disabled: true },
      { op: "disabled", id: "app-services", disabled: true },
      { op: "disabled", id: "garden", disabled: true },
      { op: "config", id: "link", config: { origin } },
      { op: "config", id: "store", config: { directory, dev: true } },
      { op: "config", id: "city", config: { city, label: "本城" } },
      { op: "config", id: "app-passport", config: { city, label: "本城" } },
    ],
  };
  device = await boot(profiles.device, [layer], {
    modules: { ...deviceModules, "@pol/app-passport": () => import("../src/index.ts") },
  });
}

afterEach(async () => {
  await device?.dispose();
  await host?.dispose();
  rmSync(dir, { recursive: true, force: true });
});

test("an invitation's link is held as 待领签证, signs nothing, and 领取签证 makes its holder a resident", async () => {
  const ada = await person();
  const bob = await person();
  await start([ada.did]);
  await submitOperation(directory, ada.did, ada.op);
  await submitOperation(directory, bob.did, bob.op);

  // Ada joins; the operator's appointment admits her and makes her coordinator.
  device.ctx.get("keys")?.load(ada);
  await granted([ROLE_TYPE], async (s) => {
    const latest = (await readCity(s, city)).chain.at(-1)?.cid;
    return s.write({
      type: ROLE_TYPE,
      key: "join",
      to: city,
      body: { who: ada.did, kind: "resident", ok: true },
      prev: latest ? [latest] : [],
    });
  });
  await vi.waitFor(async () => expect((await readCity(store(), city)).state.roles.get(ada.did)?.has("coordinator")).toBe(true), {
    timeout: 5000,
  });
  // She opens an invitation as the embassy does: the hash of a secret, and the code `<cid>.<hex>`.
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const made = await granted([INVITE_TYPE], (s) => s.write({ type: INVITE_TYPE, key: "inv-1", to: city, body: { hash: sha256(secret) } }));
  const [held] = await store().query({ to: city, type: INVITE_TYPE, by: ada.did, key: "inv-1" });
  expect(held?.header.sig).toEqual(made.sig);
  const link = invitationLink(origin, { city, cid: String(held?.cid), secret: toHex(secret) });
  // Her card in the city names her.
  await granted(["site/card"], (s) => s.write({ type: "site/card", key: "card", to: city, body: { name: "阿达", bio: "", links: [] } }));

  // Bob, on this device, opens the link: the shell hands it to the passport.
  device.ctx.get("keys")?.load(bob);
  const passport = device.ctx.get("passport");
  const before = (await store().query({ by: bob.did, type: ROLE_TYPE, all: true })).length;
  expect(await passport?.joinWith(link)).toEqual({ city, state: "held" });
  expect((await store().query({ by: bob.did, type: ROLE_TYPE, all: true })).length).toBe(before);
  page();
  await vi.waitFor(() => expect(text(page())).toContain("待领签证"));
  expect(text(page())).toContain("待领取");
  // Whoever invited is named by their card, and no DID is shown.
  expect(text(page())).toContain("阿达 邀请你");
  expect(text(page())).not.toContain("did:zu:");

  // 领取签证 signs the join carrying the invitation; the city admits him by it.
  const claim = find(page(), "领取签证")?.props.onClick as (() => Promise<void>) | undefined;
  if (!claim) throw new Error("no 领取签证 on the page");
  await claim();
  const [join] = await store().query({ by: bob.did, type: ROLE_TYPE, all: true });
  expect(join?.header.prev.map(String) ?? []).toContain(String(held?.cid));
  expect(join?.body?.code).toEqual(secret);
  await vi.waitFor(async () => expect((await readCity(store(), city)).state.residents.has(bob.did)).toBe(true));
  await vi.waitFor(() => expect(text(page())).toContain("出示签证"));
  expect(text(page())).not.toContain("待领签证");
  expect(text(page())).not.toContain("已是本城居民");

  // Opened again by a resident, the link holds nothing, and his visa says he lives there already.
  expect(await passport?.joinWith(link)).toEqual({ city, state: "resident" });
  expect(text(page())).toContain("已是本城居民");
  expect(text(page())).not.toContain("待领签证");

  // A V0.2 link and text that is no invitation are refused with a reason, and nothing is held.
  expect(await passport?.joinWith("https://old.example/passport/join/0123456789abcdef#seed")).toMatchObject({
    error: expect.stringContaining("旧版"),
  });
  expect(await passport?.joinWith("hello")).toEqual({ error: "不是邀请码" });
});

test("the view is handed the booklet: an invitation held, the page of a resident with the day they came, and a page of the past once they leave", async () => {
  const ada = await person();
  const bob = await person();
  await start([ada.did]);
  await submitOperation(directory, ada.did, ada.op);
  await submitOperation(directory, bob.did, bob.op);
  const api = device.ctx
    .get("views")
    ?.shown()
    .find((s) => s.view === "passport")?.api as PassportApi | undefined;
  if (!api) throw new Error("the passport showed no view");

  device.ctx.get("keys")?.load(ada);
  const sign = (who: string, ok: boolean) =>
    granted([ROLE_TYPE], async (s) => {
      const latest = (await readCity(s, city)).chain.at(-1)?.cid;
      return s.write({
        type: ROLE_TYPE,
        key: `r-${Date.now()}`,
        to: city,
        body: { who, kind: "resident", ok },
        prev: latest ? [latest] : [],
      });
    });
  await sign(ada.did, true);
  await vi.waitFor(async () => expect((await readCity(store(), city)).state.roles.get(ada.did)?.has("coordinator")).toBe(true), {
    timeout: 5000,
  });
  const secret = crypto.getRandomValues(new Uint8Array(32));
  await granted([INVITE_TYPE], (s) => s.write({ type: INVITE_TYPE, key: "inv-1", to: city, body: { hash: sha256(secret) } }));
  const [held] = await store().query({ to: city, type: INVITE_TYPE, by: ada.did, key: "inv-1" });
  const link = invitationLink(origin, { city, cid: String(held?.cid), secret: toHex(secret) });

  // Bob takes the invitation: one page, held, and the view is told once to turn to it.
  device.ctx.get("keys")?.load(bob);
  let told = 0;
  const off = api.watch(() => told++);
  expect(await api.take(link)).toEqual({ kind: "city", city });
  expect(api.holder().did).toBe(bob.did);
  expect(api.pages().map((p) => [p.city, p.kind, p.here])).toEqual([[city, "held", true]]);
  expect(api.now()).toBe(0);
  expect(api.turnTo()).toBe(city);
  expect(api.turnTo()).toBeUndefined();
  expect(told).toBeGreaterThan(0);

  // 入城 signs the join that carries it: he is a resident from the day the city admitted him, with no day of leaving.
  const before = Date.now();
  await api.claim(city);
  await vi.waitFor(() => expect(api.pages()[0]?.kind).toBe("resident"));
  const lived = api.pages()[0];
  expect(lived?.coordinator).toBe(false);
  expect(lived?.from).toBeGreaterThanOrEqual(before - 1000);
  expect(lived?.until).toBeUndefined();
  expect(lived?.error).toBe("");

  // He leaves with a record of his own: the page is kept, in the past, with both days, and the ribbon lies after it.
  await sign(bob.did, false);
  await vi.waitFor(async () => expect((await readCity(store(), city)).state.residents.has(bob.did)).toBe(false));
  await api.reload();
  const left = api.pages()[0];
  expect(left?.kind).toBe("past");
  expect(left?.from).toBe(lived?.from);
  expect(left?.until).toBeGreaterThanOrEqual(lived?.from ?? 0);
  expect(api.now()).toBe(1);
  off();

  // Text that is no invitation and no code is refused with a reason.
  expect(await api.take("hello")).toMatchObject({ kind: "no" });
});

test("the holder's page says 持照人 until the person has a name card, then their name, as V0.2's passport did", async () => {
  const ada = await person();
  await start([ada.did]);
  await submitOperation(directory, ada.did, ada.op);
  device.ctx.get("keys")?.load(ada);
  page();
  await vi.waitFor(() => expect(text(page())).toContain("持照人"));
  // Under it, no DID: the mark is who they are until they have a name.
  expect(text(page())).not.toContain(ada.did.slice(0, 16));
  await granted(["site/card"], (s) => s.write({ type: "site/card", key: "card", to: city, body: { name: "阿达", bio: "", links: [] } }));
  await vi.waitFor(
    () => {
      page();
      expect(text(page())).toContain("阿达");
    },
    { timeout: 15_000, interval: 200 },
  );
  expect(text(page())).not.toContain("持照人");
});

test("with no identity an invitation waits on its page, with the two ways in", async () => {
  const ada = await person();
  await start([ada.did]);
  const passport = device.ctx.get("passport");
  const code = `${bodyCid({ hash: new Uint8Array(32) })}.${"cd".repeat(32)}`;
  expect(await passport?.joinWith(`/join/${encodeURIComponent(city)}#${code}`)).toMatchObject({ city, state: "guest" });
  page();
  await vi.waitFor(() => expect(text(page())).toContain("待领签证"));
  expect(text(page())).toContain("新建身份或登录后领取签证");
  expect(find(page(), "领取签证")).toBeUndefined();
});

test("anyone checks a visa code by pol's rules: the signature, the time, and the city's chain as this device reads it", async () => {
  const ada = await person();
  const mal = await person();
  await start([ada.did]);
  await submitOperation(directory, ada.did, ada.op);
  await submitOperation(directory, mal.did, mal.op);
  // With no identity on this device, the booklet still has the page that checks codes.
  page();
  await vi.waitFor(() => expect(find(page(), "验证")).toBeDefined());

  device.ctx.get("keys")?.load(ada);
  await granted([ROLE_TYPE], async (s) => {
    const latest = (await readCity(s, city)).chain.at(-1)?.cid;
    return s.write({
      type: ROLE_TYPE,
      key: "join",
      to: city,
      body: { who: ada.did, kind: "resident", ok: true },
      prev: latest ? [latest] : [],
    });
  });
  await vi.waitFor(async () => expect((await readCity(store(), city)).state.roles.get(ada.did)?.has("coordinator")).toBe(true), {
    timeout: 5000,
  });

  const visaCode = async (signer: Person["signer"], at: number, shows = city): Promise<string> => {
    const body = { city: shows };
    const h = await signRecord({ by: ada.did, type: PASSPORT_TYPE, key: crypto.randomUUID(), at, body: bodyCid(body) }, signer);
    return base64urlEncode(encode({ h, b: body }));
  };
  const w = { verify: (h: Header) => store().verify(h), readCity: (did: string) => readCity(store(), did), now: Date.now() };
  expect(await checkCode(await visaCode(ada.signer, w.now), w)).toMatchObject({
    ok: true,
    who: ada.did,
    city: { city, standing: "coordinator" },
  });
  // A city this device's host does not hold: residence is unchecked, not denied.
  const elsewhere = "did:zu:eeeeeeeeeeeeeeeeeeeeeeee";
  expect(await checkCode(await visaCode(ada.signer, w.now, elsewhere), w)).toMatchObject({ ok: true, city: { standing: "unknown" } });
  // Old, from the future, signed by another key in her name, or not a code.
  expect(await checkCode(await visaCode(ada.signer, w.now - CODE_MS - 1), w)).toEqual({ ok: false, why: "old" });
  expect(await checkCode(await visaCode(ada.signer, w.now + 120_000), w)).toEqual({ ok: false, why: "future" });
  expect(await checkCode(await visaCode(mal.signer, w.now), w)).toEqual({ ok: false, why: "sig" });
  expect(await checkCode("hello", w)).toEqual({ ok: false, why: "read" });

  // Pasted into the page, the code opens 相遇 with what was checked.
  const field = (view: View): ViewElement | undefined => {
    if (Array.isArray(view)) return (view as readonly View[]).map(field).find((x) => x !== undefined);
    if (view === null || typeof view !== "object") return undefined;
    const el = view as ViewElement;
    return el.props.placeholder === "粘贴别人的码" ? el : field(el.children as View);
  };
  field(page())?.props.onInput?.(await visaCode(ada.signer, Date.now()));
  const verifyButton = find(page(), "验证")?.props.onClick as (() => Promise<void>) | undefined;
  if (!verifyButton) throw new Error("no 验证 on the page");
  await verifyButton();
  expect(text(page())).toContain("相遇");
  expect(text(page())).toContain("本城 · 协调者");
  expect(text(page())).toContain("本人");

  // No keepsake yet: neither page counts 纪念章 0. Her visa's 出示签证 is the booklet's one primary; 身份码 beside it is plain.
  await vi.waitFor(
    () => {
      page();
      expect(find(page(), "出示签证")?.props.class).toBe("pp-btn primary");
    },
    { timeout: 8000, interval: 500 },
  );
  expect(text(page())).not.toMatch(/纪念章\s+0/);
  expect(find(page(), "身份码")?.props.class).toBe("pp-btn pp-show");

  // She hosts an event and checks herself in at the door: a keepsake on the back of her visa, worked out from ev/seen.
  const day = Date.UTC(2026, 8, 15, 10);
  await granted(["ev/event", "ev/seen"], async (s) => {
    await s.write({
      type: "ev/event",
      key: "talk",
      to: city,
      body: { title: "读书会", start: day, end: day + 3_600_000, place: "", about: "" },
    });
    await s.write({ type: "ev/seen", key: `talk~${ada.did}`, to: city, body: { who: ada.did, event: `${ada.did}~talk`, how: "scan" } });
  });
  const turnOver = find(page(), "返回签证页");
  expect(turnOver).toBeDefined();
  await vi.waitFor(
    () => {
      page();
      expect(text(page())).toContain("纪念章 1");
    },
    { timeout: 8000, interval: 500 },
  );
  expect(text(page())).toContain("读书会");
  expect(text(page())).toContain("No.01");
  expect(text(page())).toContain("2026.09.15");
}, 20_000);

test("申请加入 signs one join however often it is pressed; the visa says 待准入 until a coordinator admits it", async () => {
  const ada = await person();
  const bob = await person();
  await start([ada.did]);
  await submitOperation(directory, ada.did, ada.op);
  await submitOperation(directory, bob.did, bob.op);
  device.ctx.get("keys")?.load(ada);
  await granted([ROLE_TYPE], async (s) => {
    const latest = (await readCity(s, city)).chain.at(-1)?.cid;
    return s.write({
      type: ROLE_TYPE,
      key: "join",
      to: city,
      body: { who: ada.did, kind: "resident", ok: true },
      prev: latest ? [latest] : [],
    });
  });
  await vi.waitFor(async () => expect((await readCity(store(), city)).state.roles.get(ada.did)?.has("coordinator")).toBe(true), {
    timeout: 5000,
  });
  // She names the city and says on its card what it is; the city signs its card again with them.
  await granted(["pol/card"], (s) =>
    s.write({ type: "pol/card", key: "about", to: city, body: { name: "测试城", about: "一座测试城，欢迎来访" } }),
  );

  device.ctx.get("keys")?.load(bob);
  const passport = device.ctx.get("passport");
  expect(await passport?.standing()).toBe("visitor");
  // The visitor's visa introduces the city by what its card says.
  await vi.waitFor(
    () => {
      page();
      expect(text(page())).toContain("一座测试城，欢迎来访");
    },
    { timeout: 15_000, interval: 300 },
  );
  // The buttons that show only a picture have a name.
  for (const name of ["扫码", "上一页", "下一页", "返回桌面"]) expect(find(page(), name)?.props.class).toBe("visually-hidden");

  // Pressed twice before the first is done: one join.
  const press = find(page(), "申请加入")?.props.onClick as (() => Promise<void>) | undefined;
  if (!press) throw new Error("no 申请加入 on the page");
  await Promise.all([press(), press()]);
  const joins = async () =>
    (await store().query({ by: bob.did, to: city, type: ROLE_TYPE, all: true })).filter((r) => r.body?.who === bob.did);
  expect(await joins()).toHaveLength(1);
  // The visa says it waits for a coordinator, and offers no second request.
  expect(text(page())).toContain("待准入");
  expect(text(page())).toContain("申请已发送，等待协调者准入");
  expect(find(page(), "申请加入")).toBeUndefined();
  // The city's sheet asks through the passport: while the join waits nothing more is signed.
  expect(await passport?.ask()).toBe("waiting");
  expect(await passport?.standing()).toBe("waiting");
  expect(await joins()).toHaveLength(1);

  // Ada admits the join; Bob is a resident, and his visa is a visa.
  const [join] = await joins();
  if (!join) throw new Error("no join");
  device.ctx.get("keys")?.load(ada);
  await granted([ROLE_TYPE], async (s) => {
    const latest = (await readCity(s, city)).chain.at(-1)?.cid;
    return s.write({
      type: ROLE_TYPE,
      key: `admit-${Date.now()}`,
      to: city,
      body: { who: bob.did, kind: "resident", ok: true },
      prev: [...(latest ? [latest] : []), join.cid],
    });
  });
  device.ctx.get("keys")?.load(bob);
  await vi.waitFor(async () => expect(await passport?.standing()).toBe("resident"), { timeout: 5000 });
  await vi.waitFor(
    () => {
      page();
      expect(text(page())).toContain("出示签证");
    },
    { timeout: 8000, interval: 500 },
  );
  expect(text(page())).not.toContain("待准入");
  // A resident's visa does not introduce the city again.
  expect(text(page())).not.toContain("一座测试城，欢迎来访");
}, 40_000);

test("a join waits while it is the person's latest word on the chain and they are not a resident", () => {
  const record = (by: string, who: string, ok: boolean) => ({ header: { by }, body: { who, kind: "resident", ok } });
  const town = (residents: string[], chain: ReturnType<typeof record>[]) =>
    ({ state: { residents: new Set(residents) }, chain }) as unknown as Parameters<typeof waitsIn>[0];
  expect(waitsIn(town([], []), "did:zu:b")).toBe(false);
  expect(waitsIn(town([], [record("did:zu:b", "did:zu:b", true)]), "did:zu:b")).toBe(true);
  // Admitted: a resident.
  expect(waitsIn(town(["did:zu:b"], [record("did:zu:b", "did:zu:b", true)]), "did:zu:b")).toBe(false);
  // Asked, then took it back.
  expect(waitsIn(town([], [record("did:zu:b", "did:zu:b", true), record("did:zu:b", "did:zu:b", false)]), "did:zu:b")).toBe(false);
  // Someone else's records about them are not their asking.
  expect(waitsIn(town([], [record("did:zu:c", "did:zu:b", true)]), "did:zu:b")).toBe(false);
});

test("the booklet's pages: the cities left first, the one left longest ago first; then where the person lives, the city this page is in before the others", () => {
  const page = (city: string, kind: VisaPage["kind"], over: Partial<VisaPage> = {}): VisaPage => ({
    city,
    name: city,
    about: "",
    hue: 0,
    kind,
    coordinator: false,
    here: false,
    handle: "",
    from: undefined,
    until: undefined,
    inviter: "",
    busy: false,
    error: "",
    ...over,
  });
  const given = [
    page("visited", "visit"),
    page("lives-a", "resident"),
    page("left-late", "past", { until: 200 }),
    page("held", "held"),
    page("lives-here", "resident", { here: true }),
    page("left-early", "past", { until: 100 }),
    page("lives-b", "resident"),
    page("waits", "waiting"),
  ];
  expect(inBooklet(given).map((p) => p.city)).toEqual([
    "left-early",
    "left-late",
    "lives-here",
    "lives-a",
    "lives-b",
    "held",
    "waits",
    "visited",
  ]);
  // Being in a city moves its page only among those of its kind: a city visited stays after where the person lives.
  expect(inBooklet([page("visited", "visit", { here: true }), page("lives", "resident")]).map((p) => p.city)).toEqual(["lives", "visited"]);
});
