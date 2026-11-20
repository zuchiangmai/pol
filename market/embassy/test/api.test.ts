// What 大使馆 hands to V0.2's view (src/api.ts): the city read from the chain,
// and the steps signed through it, by the rules of specs/city.md.

import { start, type TestDevice } from "@pol/app-kit/testing";
import type { EmbassyApi } from "@pol/app-kit/views/embassy";
import { base32Encode, fromHex, INVITE_TYPE, ROLE_TYPE, sha256, utf8 } from "@pol/zu";
import { expect, test } from "vitest";
import * as embassy from "../src/index.ts";
import { CITY, chained } from "./chain.ts";

const [ADA, BOB, CY, DAN] = ["did:zu:ada", "did:zu:bob", "did:zu:cy", "did:zu:dan"] as const;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};
/** The api the app showed, read again after what the test put on the chain. */
async function apiOf(device: TestDevice): Promise<EmbassyApi> {
  const api = device.shown()?.api as EmbassyApi;
  expect(device.shown()?.view).toBe("embassy");
  api.load();
  await settle();
  return api;
}
const city = (api: EmbassyApi) => {
  const c = api.city();
  if (!c) throw new Error("no city read");
  return c;
};
const signedBy = (device: TestDevice, type: string, by: string) => device.records(type).filter((r) => r.header.by === by);

test("an inviter opens an invitation, the invited person joins with its code and is a resident, and the city says who let them in", async () => {
  const device = start(embassy, { me: BOB });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB, "inviter");
  const api = await apiOf(device);
  expect(api.mine().map((c) => c.id)).toEqual([CITY]);
  expect(api.standing()).toMatchObject({ resident: true, inviter: true, coordinator: false, invites: true });

  const opened = await api.invite();
  const [made] = device.records(INVITE_TYPE);
  expect(made?.header).toMatchObject({ type: INVITE_TYPE, to: CITY, by: BOB });
  expect(opened.code).toMatch(new RegExp(`^${made?.cid}\\.[0-9a-f]{64}$`));
  const [inv] = city(api).invites;
  expect(inv).toMatchObject({ by: BOB, n: 1, used: [], revoked: false, pending: false });
  // The secret stays on this device, so the link can be shown again.
  expect(await api.codeOf(inv as never)).toBe(opened.code);

  // The person invited joins with the code, as 护照 does: the invitation admits them.
  const [cid, secret] = opened.code.split(".") as [string, string];
  chain.role(DAN, { who: DAN, kind: "resident", ok: true, code: fromHex(secret) }, [cid]);
  await apiOf(device);
  const c = city(api);
  expect(c.members.has(DAN)).toBe(true);
  expect(c.invites[0]?.used).toEqual([DAN]);
  expect(api.admitOf(c, DAN)?.by).toBe(inv?.key);
  expect(api.log(c).find((e) => e.type === "polis/admit" && e.by === DAN)).toMatchObject({ via: "link", kind: "gate" });
  // An invitation's opening is in the log too; the join it admitted is not listed twice.
  expect(api.log(c).some((e) => e.type === "polis/invite" && e.by === BOB)).toBe(true);
  expect(api.log(c).some((e) => e.type === "polis/join" && e.by === DAN)).toBe(false);
});

test("a coordinator admits a waiting join: the person is a resident, admitted by her", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.role(CY, { who: CY, kind: "resident", ok: true });
  const api = await apiOf(device);
  const [join] = city(api).pending;
  expect(join).toMatchObject({ type: "polis/join", by: CY });

  await api.admit(join as never);
  expect(signedBy(device, ROLE_TYPE, ADA).at(-1)?.body).toEqual({ who: CY, kind: "resident", ok: true });
  const c = city(api);
  expect(c.members.has(CY)).toBe(true);
  expect(c.pending).toEqual([]);
  expect(api.admitOf(c, CY)).toMatchObject({ by: ADA, links: [CITY, join?.id, CY] });
  expect(api.log(c)[0]).toMatchObject({ type: "polis/admit", by: ADA, who: CY });
});

test("someone who holds no office is refused in the operation itself, and signs nothing", async () => {
  const device = start(embassy, { me: BOB });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  chain.role(CY, { who: CY, kind: "resident", ok: true });
  const api = await apiOf(device);
  expect(api.mine()).toEqual([]);
  const [join] = city(api).pending;

  await expect(api.invite()).rejects.toThrow("仅协调者和邀请人可邀请");
  await expect(api.admit(join as never)).rejects.toThrow();
  await expect(api.appoint(CY, "curator", true)).rejects.toThrow();
  await expect(api.vote(ADA, false)).rejects.toThrow();
  expect(signedBy(device, ROLE_TYPE, BOB).filter((r) => (r.body as { who?: string }).who !== BOB)).toEqual([]);
  expect(device.records(INVITE_TYPE)).toEqual([]);
  expect(city(api).members.has(CY)).toBe(false);
});

test("with no way to the city an invitation waits on the device and says so, and an admission is refused until the city is back", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.role(CY, { who: CY, kind: "resident", ok: true });
  const api = await apiOf(device);
  device.online(false);

  await api.invite();
  expect(city(api).invites[0]?.pending).toBe(true);
  // A governance record counts only once the host has put it on the chain: it is not kept to wait.
  await expect(api.admit(city(api).pending[0] as never)).rejects.toThrow("无法连接");
  expect(city(api).members.has(CY)).toBe(false);

  device.online(true);
  await settle();
  expect(city(api).invites[0]?.pending).toBe(false);
  await api.admit(city(api).pending[0] as never);
  expect(city(api).members.has(CY)).toBe(true);
});

test("an invitation is withdrawn by the one who opened it, not by another", async () => {
  const device = start(embassy, { me: BOB });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB, "inviter");
  const api = await apiOf(device);
  await api.invite();
  device.tick(1000);
  const [mine] = city(api).invites;
  await api.revoke(mine as never);
  const c = city(api);
  expect(c.invites[0]).toMatchObject({ revoked: true, used: [] });
  expect(api.log(c).some((e) => e.type === "polis/revoke" && e.by === BOB)).toBe(true);
  expect(device.records(INVITE_TYPE)).toEqual([]);

  // A coordinator cannot remove someone else's record: pol says so.
  device.tick(1000);
  await api.invite();
  device.as(ADA, ["coordinator"]);
  const other = await apiOf(device);
  const open = city(other).invites.find((i) => !i.revoked);
  await expect(other.revoke(open as never)).rejects.toThrow("仅开设此邀请的人可撤回");
  expect(device.records(INVITE_TYPE)).toHaveLength(1);
});

test("what pol lacks throws an error that names it", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.role(CY, { who: CY, kind: "resident", ok: true });
  const api = await apiOf(device);
  const [join] = city(api).pending;
  const before = device.records(ROLE_TYPE).length;
  await expect(api.decline(join as never, "")).rejects.toThrow(/^pol has no record for declining a join/);
  await expect(api.seat("a guest", 0)).rejects.toThrow(/^pol has no named visa/);
  // A host that runs no ai service has no key to set.
  await expect(api.setKey("deepseek", "x")).rejects.toThrow("此主机未提供该服务");
  expect(device.records(ROLE_TYPE)).toHaveLength(before);
});

test("a coordinator appoints and dismisses a curator and an inviter at once, and the city says since when and by whom", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  chain.resident(CY);
  const api = await apiOf(device);

  await api.appoint(BOB, "curator", true);
  device.tick(1000);
  await api.appoint(CY, "inviter", true);
  let c = city(api);
  expect([...c.curators]).toEqual([BOB]);
  expect([...c.inviters]).toEqual([CY]);
  expect(c.curatorLog.get(BOB)).toMatchObject([{ by: ADA, on: true }]);
  expect(c.inviterLog.get(CY)?.[0]?.at).toBe(device.ctx.clock.now());

  device.tick(1000);
  await api.appoint(BOB, "curator", false);
  c = city(api);
  expect(c.curators.size).toBe(0);
  expect(c.curatorLog.get(BOB)?.map((s) => s.on)).toEqual([true, false]);
  const log = api.log(c);
  expect(log.filter((e) => e.type === "polis/curator").map((e) => [e.who, e.on, e.by])).toEqual([
    [BOB, false, ADA],
    [BOB, true, ADA],
  ]);
  expect(log.find((e) => e.type === "polis/inviter")).toMatchObject({ who: CY, on: true, by: ADA, kind: "invite" });
  // An inviter who is a resident opens the embassy too.
  device.as(CY);
  expect((await apiOf(device)).mine()).toHaveLength(1);
});

test("with two coordinators a proposal waits as a motion for the second vote, then passes", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB, "coordinator");
  chain.resident(CY);
  const api = await apiOf(device);

  // pol's records carry no reason: one given is refused rather than dropped.
  await expect(api.vote(CY, true, "她办事稳妥")).rejects.toThrow(/^pol has no reason on a vote/);
  await api.vote(CY, true);
  let c = city(api);
  expect(c.coords.has(CY)).toBe(false);
  expect(c.motions).toHaveLength(1);
  expect(c.motions[0]).toMatchObject({ kind: "coord", who: CY, on: true, by: ADA, n: 2, need: 2 });
  expect([...(c.motions[0]?.votes ?? [])]).toEqual([ADA]);
  expect(api.log(c)[0]).toMatchObject({ type: "polis/coord", who: CY, on: true, pending: true });
  // Who voted has no second vote.
  await expect(api.vote(CY, true)).rejects.toThrow();

  device.as(BOB, ["coordinator"]);
  device.tick(60_000);
  const bob = await apiOf(device);
  await bob.vote(CY, true);
  c = city(bob);
  expect(c.coords.has(CY)).toBe(true);
  expect(c.motions).toEqual([]);
  // The office counts from the vote that passed it; it was opened by the first coordinator.
  expect(c.coordLog.get(CY)).toMatchObject([{ on: true, by: ADA }]);
  const votes = bob.log(c).filter((e) => e.type === "polis/coord" && e.who === CY);
  expect(votes.map((e) => [e.by, e.approve === true, e.pending === true])).toEqual([
    [BOB, true, false],
    [ADA, false, false],
  ]);
});

test("a person gives up an office and leaves on their own, and the log says so once", async () => {
  const device = start(embassy, { me: BOB });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB, "curator", "inviter");
  const api = await apiOf(device);
  await api.resign("curator");
  expect(city(api).curators.has(BOB)).toBe(false);
  expect(signedBy(device, ROLE_TYPE, BOB).at(-1)?.body).toEqual({ who: BOB, kind: "curator", ok: false });
  device.tick(1000);
  await api.leave();
  const c = city(api);
  expect(c.members.has(BOB)).toBe(false);
  expect(c.inviters.has(BOB)).toBe(false);
  expect(api.mine()).toEqual([]);
  const log = api.log(c);
  expect(log[0]).toMatchObject({ type: "polis/leave", by: BOB });
  expect(log.filter((e) => e.type === "polis/inviter" && e.on === false)).toEqual([]);
  // Giving up an office one does not hold signs nothing.
  await expect(api.resign("coordinator")).rejects.toThrow();
});

test("a record the rules give no effect to changes nothing the view reads", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  chain.resident(DAN);
  // A resident who holds no office appoints a curator and admits no one: no effect.
  chain.role(DAN, { who: BOB, kind: "curator", ok: true });
  const api = await apiOf(device);
  const c = city(api);
  expect(c.curators.size).toBe(0);
  expect(c.curatorLog.size).toBe(0);
  expect(api.log(c).some((e) => e.type === "polis/curator")).toBe(false);
});

const LOGO = "data:image/webp;base64,UklGRhYAAABXRUJQVlA4";

test("a coordinator changes the city's card: it shows at once, the log says who, and the city's own card takes its place", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  device.seed(CITY, { type: "pol/city", key: "card", to: CITY, body: { name: "polis" } });
  const api = await apiOf(device);
  expect(city(api)).toMatchObject({ name: "polis", about: "", logo: "" });

  await api.edit("name", " 清迈 ");
  const [ask] = signedBy(device, "pol/card", ADA);
  expect(ask?.header).toMatchObject({ type: "pol/card", to: CITY });
  expect(ask?.body).toEqual({ name: "清迈" });
  // Shown before the city's host has signed the card with it.
  expect(city(api).name).toBe("清迈");
  device.tick(1000);
  await api.edit("about", "做东西的人的城");
  device.tick(1000);
  await api.logo(LOGO);
  expect(city(api)).toMatchObject({ name: "清迈", about: "做东西的人的城", logo: LOGO });
  // Under 外观, as V0.2 filed them, each saying which of the name and the description it changed.
  expect(
    api
      .log(city(api))
      .filter((e) => e.type === "polis/edit" || e.type === "polis/logo")
      .map((e) => [e.type, e.by, e.kind, e.on, e.fields]),
  ).toEqual([
    ["polis/logo", ADA, "look", true, undefined],
    ["polis/edit", ADA, "look", undefined, ["about"]],
    ["polis/edit", ADA, "look", undefined, ["name"]],
  ]);

  // The city signs its card with the first two; the third is still to come, and shows on top of it.
  const asks = signedBy(device, "pol/card", ADA).sort((a, b) => Number(a.header.at) - Number(b.header.at));
  device.seed(CITY, { type: "pol/city", key: "card", to: CITY, body: { name: "清迈", about: "城", asked: Number(asks[1]?.header.at) } });
  await apiOf(device);
  expect(city(api)).toMatchObject({ name: "清迈", about: "城", logo: LOGO });

  // A word from a resident who holds no coordinator's office changes nothing shown, and they cannot sign one here.
  device.seed(BOB, { type: "pol/card", key: "b", to: CITY, body: { name: "Bob's" } });
  await apiOf(device);
  expect(city(api).name).toBe("清迈");
  device.as(BOB, []);
  const other = await apiOf(device);
  await expect(other.edit("name", "Bob's")).rejects.toThrow("仅协调者可修改城的资料");
  await expect(api.edit("name", "x".repeat(41))).rejects.toThrow();
});

test("a coordinator reads the state of the city's keyed services, sets a key the host keeps, and asks it to check one; never the key", async () => {
  const asked: [string, string, unknown][] = [];
  let ai = { key: "missing", at: 0, from: "" };
  const device = start(embassy, {
    me: ADA,
    services: {
      ai: async (call, input) => {
        asked.push(["ai", call, input]);
        if (call === "key") ai = { key: "ok", at: 7, from: "city" };
        return { ...ai, provider: "DeepSeek", model: "deepseek-flash" };
      },
      stt: async (call, input) => {
        asked.push(["stt", call, input]);
        // The host could not reach Soniox when asked to check (svc-kit.ts: a word of its own, the probe's time).
        if ((input as { check?: boolean }).check)
          return { key: "unreachable", at: 9, from: "host", probed: 9, provider: "Soniox", model: "x" };
        return { key: "unknown", at: 0, from: "host", provider: "Soniox", model: "x" };
      },
    },
  });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  const api = await apiOf(device);
  await settle();
  expect(api.keys()).toEqual({ deepseek: { state: "missing", at: 0, from: "" }, soniox: { state: "unknown", at: 0, from: "host" } });

  await api.setKey("deepseek", "sk-city");
  expect(api.keys().deepseek).toEqual({ state: "ok", at: 7, from: "city" });
  expect(asked).toContainEqual(["ai", "key", { key: "sk-city" }]);
  await api.probeKey("soniox");
  expect(asked.at(-1)).toEqual(["stt", "state", { check: true }]);
  expect(api.keys().soniox).toEqual({ state: "unreachable", at: 9, from: "host" });
  // The city logs who changed which key (pol/keys, signed by the city's host), never the key.
  device.seed(CITY, { type: "pol/keys", key: "ai", to: CITY, body: { by: ADA, on: true } });
  await apiOf(device);
  // Under the keys' own filter (服务与密钥).
  expect(api.log(city(api)).find((e) => e.type === "polis/keys")).toMatchObject({ by: ADA, what: "deepseek", on: true, kind: "server" });

  // Someone who holds no coordinator's office is told nothing about the keys, and cannot set one.
  device.as(BOB, []);
  const other = await apiOf(device);
  await settle();
  expect(other.keys()).toEqual({});
  await expect(other.setKey("deepseek", "sk-bob")).rejects.toThrow("仅协调者可配置密钥");
});

test("a coordinator says how joins are admitted, on the city's card; the log says who changed it", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  device.seed(CITY, { type: "pol/city", key: "card", to: CITY, body: { name: "polis", admit: "manual" } });
  const api = await apiOf(device);
  expect(city(api).admit).toBe("manual");
  await api.setAdmit("open");
  expect(signedBy(device, "pol/card", ADA)[0]?.body).toEqual({ admit: "open" });
  expect(city(api).admit).toBe("open");
  expect(api.log(city(api)).find((e) => e.type === "pol/admit")).toMatchObject({ by: ADA, on: true, kind: "gate" });
});

test("a coordinator takes the city off the public list and puts it back, on the city's card; the log says who; a short name is refused", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  device.seed(CITY, { type: "pol/city", key: "card", to: CITY, body: { name: "polis" } });
  const api = await apiOf(device);
  // Listed by default (zumind 0153; V0.2 was the other way round).
  expect(city(api).open).toBe(true);

  await api.setOpen({ on: false });
  expect(signedBy(device, "pol/card", ADA)[0]?.body).toEqual({ listed: false });
  expect(city(api).open).toBe(false);
  expect(api.log(city(api)).find((e) => e.type === "polis/open")).toMatchObject({ by: ADA, open: false, kind: "coord" });

  // The city's host signs it into the card: still off the list.
  const [ask] = signedBy(device, "pol/card", ADA);
  device.seed(CITY, { type: "pol/city", key: "card", to: CITY, body: { name: "polis", listed: false, asked: Number(ask?.header.at) } });
  await apiOf(device);
  expect(city(api).open).toBe(false);

  // Offline, putting it back waits on the device and shows at once.
  device.online(false);
  device.tick(1000);
  await api.setOpen({ on: true });
  expect(city(api).open).toBe(true);
  const back = signedBy(device, "pol/card", ADA).find((r) => r.body?.listed === true);
  expect(back?.pending).toBe(true);
  device.online(true);
  await settle();

  await expect(api.setOpen({ slug: "polis" })).rejects.toThrow(/^pol has no short names/);
  // Someone who holds no coordinator's office cannot.
  device.as(BOB, []);
  const other = await apiOf(device);
  await expect(other.setOpen({ on: false })).rejects.toThrow("仅协调者可修改城的资料");
  expect(signedBy(device, "pol/card", BOB)).toEqual([]);
});

/** An app's ID as packages/device market.ts makes it: the hash of its publisher's DID and its short name. */
const appId = (publisher: string, name: string): string => base32Encode(sha256(utf8(`${publisher}\u0000${name}`))).slice(0, 26);

test("the log says what officers signed in 策展 and 本城的应用, each counted only from someone in office when they signed it", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB, "curator");
  chain.resident(CY);
  device.seed(CY, { type: "ev/event", key: "e1", to: CITY, body: { title: "读书会", start: 1, end: 2, place: "", about: "" } });
  device.seed(CY, {
    type: "app/listing",
    key: "notes",
    to: CITY,
    body: { name: "notes", title: "便签", summary: "记一笔", version: "1.0.0", code: "", grants: {} },
  });
  const own = appId(CY, "notes");
  const shipped = appId("pol", "events");
  device.tick(1000);
  // A curator approves, then rejects at the same path: both are in the log. A resident who holds no office reviews too.
  device.seed(BOB, { type: "ev/review", key: `${CY}~e1`, to: CITY, body: { ok: true } });
  device.seed(CY, { type: "ev/review", key: `${CY}~e1`, to: CITY, body: { ok: true } });
  device.tick(1000);
  device.seed(BOB, { type: "ev/review", key: `${CY}~e1`, to: CITY, body: { ok: false, why: "时间冲突" } });
  // A coordinator takes the resident's app down and makes an app that came with pol a default; a curator and the city sign the same.
  device.seed(ADA, { type: "app/takedown", key: own, to: CITY, body: { app: own, ok: true } });
  device.seed(ADA, { type: "app/default", key: shipped, to: CITY, body: { app: shipped, ok: true } });
  device.seed(BOB, { type: "app/default", key: own, to: CITY, body: { app: own, ok: true } });
  device.seed(CITY, { type: "app/default", key: own, to: CITY, body: { app: own, ok: true } });
  const api = await apiOf(device);
  const log = api.log(city(api));

  expect(log.filter((e) => e.type === "polis/review").map((e) => [e.by, e.on, e.title, e.kind])).toEqual([
    [BOB, false, "读书会", "events"],
    [BOB, true, "读书会", "events"],
  ]);
  // The listing names the resident's app; nothing here names one that came with pol.
  expect(log.filter((e) => e.kind === "apps").map((e) => [e.type, e.by, e.on, e.name])).toEqual(
    expect.arrayContaining([
      ["polis/delist", ADA, true, "便签"],
      ["polis/default", ADA, true, ""],
    ]),
  );
  expect(log.filter((e) => e.kind === "apps")).toHaveLength(2);
});
