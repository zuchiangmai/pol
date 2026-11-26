// 大使馆's model (src/embassy.ts), driven as its interface plugin drives it:
// the city read from the chain into one source, and the steps signed through
// its actions, by the rules of specs/city.md.

import { type FakeService, start, type TestDevice } from "@pol/app-kit/testing";
import { base32Encode, fromHex, INVITE_TYPE, ROLE_TYPE, sha256, utf8 } from "@pol/zu";
import { expect, test, vi } from "vitest";
import * as embassy from "../src/index.ts";
import type { Embassy, EmbassyCity, EmbassyModel } from "../src/model.ts";
import { CITY, chained } from "./chain.ts";

const [ADA, BOB, CY, DAN] = ["did:zu:ada", "did:zu:bob", "did:zu:cy", "did:zu:dan"] as const;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

/** The model's actions, and its snapshot read as the page reads it. */
type Look = EmbassyModel & {
  now(): Embassy;
  city(): EmbassyCity | null;
  /** The city, when the person runs it. */
  mine(): readonly EmbassyCity[];
  log(): Embassy["log"];
  keys(): Embassy["keys"];
};

/**
 * The model the app handed the page, once what the test put on the chain has been read: the test device tells the
 * app's watchers when what waited is delivered (`online(true)`), as a device does when records arrive. With `away`,
 * the device stays as it is (no way to the city), and the app's first reading is the one waited for.
 */
async function apiOf(device: TestDevice, away = false): Promise<Look> {
  const model = device.model<EmbassyModel>("embassy");
  if (!away) device.online(true);
  await device.settle();
  await settle();
  const now = (): Embassy => model.sources.embassy.getSnapshot();
  return {
    ...model,
    now,
    city: () => now().city,
    mine: () => (now().runs && now().city ? [now().city as EmbassyCity] : []),
    log: () => now().log,
    keys: () => now().keys,
  };
}
const city = (api: Look): EmbassyCity => {
  const c = api.city();
  if (!c) throw new Error("no city read");
  return c;
};
const admitOf = (c: EmbassyCity, who: string) => c.admits.filter((a) => a.links[2] === who).at(-1);
const signedBy = (device: TestDevice, type: string, by: string) => device.records(type).filter((r) => r.header.by === by);

test("an inviter opens an invitation, the invited person joins with its code and is a resident, and the city says who let them in", async () => {
  const device = start(embassy, { me: BOB });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB, "inviter");
  const api = await apiOf(device);
  expect(api.mine().map((c) => c.id)).toEqual([CITY]);
  expect(api.now()).toMatchObject({ me: BOB, settled: true, runs: true, resident: true });
  expect(city(api).inviters.has(BOB)).toBe(true);
  expect(city(api).coords.has(BOB)).toBe(false);

  const opened = await api.invite();
  const [made] = device.records(INVITE_TYPE);
  expect(made?.header).toMatchObject({ type: INVITE_TYPE, to: CITY, by: BOB });
  expect(opened.code).toMatch(new RegExp(`^${made?.cid}\\.[0-9a-f]{64}$`));
  const [inv] = city(api).invites;
  expect(inv).toMatchObject({ by: BOB, used: [], revoked: false, pending: false });
  // The secret stays on this device, so the link can be shown again.
  expect(await api.codeOf(inv as never)).toBe(opened.code);

  // The person invited joins with the code, as 护照 does: the invitation admits them.
  const [cid, secret] = opened.code.split(".") as [string, string];
  chain.role(DAN, { who: DAN, kind: "resident", ok: true, code: fromHex(secret) }, [cid]);
  await apiOf(device);
  const c = city(api);
  expect(c.members.has(DAN)).toBe(true);
  expect(c.invites[0]?.used).toEqual([DAN]);
  expect(admitOf(c, DAN)?.by).toBe(inv?.key);
  expect(api.log().find((e) => e.type === "polis/admit" && e.by === DAN)).toMatchObject({ via: "link", kind: "gate" });
  // An invitation's opening is in the log too; the join it admitted is not listed twice.
  expect(api.log().some((e) => e.type === "polis/invite" && e.by === BOB)).toBe(true);
  expect(api.log().some((e) => e.type === "polis/join" && e.by === DAN)).toBe(false);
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
  expect(admitOf(c, CY)).toMatchObject({ by: ADA, links: [CITY, join?.id, CY] });
  expect(api.log()[0]).toMatchObject({ type: "polis/admit", by: ADA, who: CY });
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
  expect(api.log().some((e) => e.type === "polis/revoke" && e.by === BOB)).toBe(true);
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
  const log = api.log();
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
  expect(api.log()[0]).toMatchObject({ type: "polis/coord", who: CY, on: true, pending: true });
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
  const votes = bob.log().filter((e) => e.type === "polis/coord" && e.who === CY);
  expect(votes.map((e) => [e.by, e.approve === true, e.pending === true])).toEqual([
    [BOB, true, false],
    [ADA, false, false],
  ]);
});

test("a person gives up an office, then leaves the city, and the log says so once", async () => {
  const device = start(embassy, { me: BOB });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB, "curator", "inviter");
  const api = await apiOf(device);
  await api.resign("curator");
  expect(city(api).curators.has(BOB)).toBe(false);
  expect(signedBy(device, ROLE_TYPE, BOB).at(-1)?.body).toEqual({ who: BOB, kind: "curator", ok: false });
  device.tick(1000);
  chain.role(BOB, { who: BOB, kind: "resident", ok: false });
  await apiOf(device);
  const c = city(api);
  expect(c.members.has(BOB)).toBe(false);
  expect(c.inviters.has(BOB)).toBe(false);
  expect(api.mine()).toEqual([]);
  const log = api.log();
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
  expect(api.log().some((e) => e.type === "polis/curator")).toBe(false);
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
      .log()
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
        if (call === "key") {
          const k = (input as { key?: string }).key;
          ai = k ? { key: "ok", at: 7, from: "city" } : { key: "unknown", at: 0, from: "host" };
        }
        return { ...ai, provider: "DeepSeek", model: "deepseek-flash" };
      },
      stt: async (call, input) => {
        asked.push(["stt", call, input]);
        // The host could not reach Soniox when asked to check (svc-kit.ts: a word of its own, the probe's time).
        if ((input as { check?: boolean }).check)
          return {
            key: "unreachable",
            at: 9,
            from: "host",
            probed: 9,
            provider: "Soniox",
            model: "x",
            failed: { word: "timeout", status: 0, at: 9 },
          };
        return { key: "unknown", at: 0, from: "host", provider: "Soniox", model: "x" };
      },
      art: async (call, input) => {
        asked.push(["art", call, input]);
        return { key: "ok", at: 12, from: "city", provider: "OpenRouter", model: "gemini-image", balance: "12.50", currency: "USD" };
      },
      link: async () => ({ ok: true }),
    },
  });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  const api = await apiOf(device);
  await settle();
  expect(api.now().services).toEqual(["ai", "stt", "art", "link"]);
  expect(api.keys()).toEqual({
    deepseek: { state: "missing", at: 0, from: "", model: "deepseek-flash" },
    soniox: { state: "unknown", at: 0, from: "host", model: "x" },
    openrouter: { state: "ok", at: 12, from: "city", model: "gemini-image", balance: "12.50", currency: "USD" },
  });

  await api.setKey("deepseek", "sk-city");
  expect(api.keys().deepseek).toEqual({ state: "ok", at: 7, from: "city", model: "deepseek-flash" });
  expect(asked).toContainEqual(["ai", "key", { key: "sk-city" }]);
  await api.setKey("deepseek", "");
  expect(api.keys().deepseek).toEqual({ state: "unknown", at: 0, from: "host", model: "deepseek-flash" });
  expect(asked).toContainEqual(["ai", "key", { key: "" }]);
  await api.probeKey("soniox");
  expect(asked.at(-1)).toEqual(["stt", "state", { check: true }]);
  expect(api.keys().soniox).toEqual({
    state: "unreachable",
    at: 9,
    from: "host",
    model: "x",
    failed: { word: "timeout", status: 0, at: 9 },
  });
  // The city logs who changed which key (pol/keys, signed by the city's host), never the key.
  device.seed(CITY, { type: "pol/keys", key: "ai", to: CITY, body: { by: ADA, on: true } });
  device.seed(CITY, { type: "pol/keys", key: "art", to: CITY, body: { by: ADA, on: true } });
  await apiOf(device);
  // Under the keys' own filter (服务与密钥).
  expect(
    api
      .log()
      .filter((e) => e.type === "polis/keys")
      .map((e) => [e.what, e.on, e.kind]),
  ).toEqual([
    ["openrouter", true, "server"],
    ["deepseek", true, "server"],
  ]);

  // Someone who holds no coordinator's office is told nothing about the keys, and cannot set one.
  device.as(BOB, []);
  const other = await apiOf(device);
  await settle();
  expect(other.keys()).toEqual({});
  await expect(other.setKey("deepseek", "sk-bob")).rejects.toThrow("仅协调者可配置密钥");
});

test("a coordinator reads which of the social platforms' application credentials are set, sets and clears them; never a value", async () => {
  const asked: [string, string, unknown][] = [];
  // A host's svc-social as it answers (app-keys.ts): set or missing, and where from; never the value.
  const held: Record<string, Record<string, string>> = { x: {}, ins: {} };
  const names: Record<string, readonly string[]> = { x: ["clientId", "clientSecret"], ins: ["appId", "appSecret"] };
  const social =
    (platform: string): FakeService =>
    async (call, input) => {
      asked.push([platform, call, input]);
      if (call === "key") {
        const name = String(input.name);
        const key = String(input.key);
        if (key) (held[platform] as Record<string, string>)[name] = key;
        else delete held[platform]?.[name];
      }
      return {
        keys: (names[platform] ?? []).map((name) =>
          held[platform]?.[name] ? { name, key: "unknown", from: "city" } : { name, key: "missing", from: "" },
        ),
      };
    };
  const device = start(embassy, { me: ADA, services: { x: social("x"), ins: social("ins") } });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  const api = await apiOf(device);
  await settle();
  // No farcaster service on this host: no row for it.
  expect(api.now().apps).toEqual({
    x: [
      { name: "clientId", set: false, from: "" },
      { name: "clientSecret", set: false, from: "" },
    ],
    ins: [
      { name: "appId", set: false, from: "" },
      { name: "appSecret", set: false, from: "" },
    ],
  });

  await api.setAppKeys("x", { clientId: "cid", clientSecret: "csecret" });
  expect(asked).toContainEqual(["x", "key", { name: "clientId", key: "cid" }]);
  expect(asked).toContainEqual(["x", "key", { name: "clientSecret", key: "csecret" }]);
  expect(api.now().apps?.x).toEqual([
    { name: "clientId", set: true, from: "city" },
    { name: "clientSecret", set: true, from: "city" },
  ]);
  expect(JSON.stringify(api.now())).not.toContain("csecret");

  await api.setAppKeys("x", { clientId: "", clientSecret: "" });
  expect(api.now().apps?.x?.every((k) => !k.set)).toBe(true);
  await expect(api.setAppKeys("farcaster", { apiKey: "k" })).rejects.toThrow("此主机未提供该服务");

  // Someone who holds no coordinator's office is told nothing about them, and cannot set one.
  device.as(BOB, []);
  const other = await apiOf(device);
  await settle();
  expect(other.now().apps).toEqual({});
  await expect(other.setAppKeys("x", { clientId: "b" })).rejects.toThrow("仅协调者可配置密钥");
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
  expect(api.log().find((e) => e.type === "pol/admit")).toMatchObject({ by: ADA, on: true, kind: "gate" });
});

test("a coordinator takes the city off the public list and puts it back, on the city's card; the log says who", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  device.seed(CITY, { type: "pol/city", key: "card", to: CITY, body: { name: "polis" } });
  const api = await apiOf(device);
  // Listed by default (zumind 0153; V0.2 was the other way round).
  expect(city(api).open).toBe(true);

  await api.setOpen(false);
  expect(signedBy(device, "pol/card", ADA)[0]?.body).toEqual({ listed: false });
  expect(city(api).open).toBe(false);
  expect(api.log().find((e) => e.type === "polis/open")).toMatchObject({ by: ADA, open: false, kind: "coord" });

  // The city's host signs it into the card: still off the list.
  const [ask] = signedBy(device, "pol/card", ADA);
  device.seed(CITY, { type: "pol/city", key: "card", to: CITY, body: { name: "polis", listed: false, asked: Number(ask?.header.at) } });
  await apiOf(device);
  expect(city(api).open).toBe(false);

  // Offline, putting it back waits on the device and shows at once.
  device.online(false);
  device.tick(1000);
  await api.setOpen(true);
  expect(city(api).open).toBe(true);
  const back = signedBy(device, "pol/card", ADA).find((r) => r.body?.listed === true);
  expect(back?.pending).toBe(true);
  device.online(true);
  await settle();

  // Someone who holds no coordinator's office cannot.
  device.as(BOB, []);
  const other = await apiOf(device);
  await expect(other.setOpen(false)).rejects.toThrow("仅协调者可修改城的资料");
  expect(signedBy(device, "pol/card", BOB)).toEqual([]);
});

test("a coordinator closes the city and opens it again, on the city's card (zumind 0184); while it is closed, only opening it counts", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  device.seed(CITY, { type: "pol/city", key: "card", to: CITY, body: { name: "polis" } });
  const api = await apiOf(device);
  expect(city(api).closed).toBe(0);

  await api.setClosed(true);
  const [ask] = signedBy(device, "pol/card", ADA);
  expect(ask?.body).toEqual({ closed: true });
  // Shown at once, as the city's host will sign it: closed at the time of the word.
  expect(city(api).closed).toBe(Number(ask?.header.at));

  // The host signs it into the card; a word that does not open it changes nothing on the card as shown.
  device.seed(CITY, {
    type: "pol/city",
    key: "card",
    to: CITY,
    body: { name: "polis", asked: Number(ask?.header.at), closed: Number(ask?.header.at) },
  });
  await apiOf(device);
  device.tick(1000);
  await api.edit("name", "Elsewhere");
  expect(city(api)).toMatchObject({ name: "polis", closed: Number(ask?.header.at) });

  device.tick(1000);
  await api.setClosed(false);
  expect(signedBy(device, "pol/card", ADA).some((r) => r.body?.closed === false)).toBe(true);
  expect(city(api).closed).toBe(0);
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
  const log = api.log();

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

test("a reading again reads this device alone, and keeps each part that did not change", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  const api = await apiOf(device);
  const before = api.now();
  const refresh = vi.spyOn(device.ctx.city, "refresh");
  // A record that changes nothing the page reads: read again, from this device, and nothing new to draw.
  device.seed(BOB, { type: "notice/post", key: "n1", to: CITY, body: { text: "周五停水" } });
  await apiOf(device);
  expect(refresh).not.toHaveBeenCalled();
  expect(api.now()).toBe(before);
  // A join: the city is new, the log that did not change is the same.
  chain.role(CY, { who: CY, kind: "resident", ok: true });
  await apiOf(device);
  expect(refresh).not.toHaveBeenCalled();
  expect(api.now().city).not.toBe(before.city);
  expect(city(api).pending.map((j) => j.by)).toEqual([CY]);
});

test("opened with no way to the city, it shows what this device holds, and what is written waits on the device", async () => {
  const device = start(embassy, { me: ADA, offline: true });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  const api = await apiOf(device, true);
  expect(api.now()).toMatchObject({ settled: true, runs: true, resident: true });
  expect([...city(api).members]).toEqual([ADA, BOB]);

  await api.invite();
  await api.edit("about", "做东西的人的城");
  expect(city(api).invites[0]?.pending).toBe(true);
  expect(city(api).about).toBe("做东西的人的城");
  expect(signedBy(device, "pol/card", ADA)[0]?.pending).toBe(true);
});

test("a coordinator gives the city a tagline with no way to the city: shown at once, waiting on the device; one too long is refused", async () => {
  const device = start(embassy, { me: ADA, offline: true });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  device.seed(CITY, { type: "pol/city", key: "card", to: CITY, body: { name: "polis" } });
  const api = await apiOf(device, true);
  expect(city(api).tagline).toBe("");
  await api.edit("tagline", " 一座做东西的城 ");
  const [ask] = signedBy(device, "pol/card", ADA);
  expect(ask?.body).toEqual({ tagline: "一座做东西的城" });
  expect(ask?.pending).toBe(true);
  expect(city(api)).toMatchObject({ name: "polis", tagline: "一座做东西的城" });
  // Not under 外观: the log says which of the name and the description changed, and a tagline is neither (zumind 0180).
  expect(api.log().filter((e) => e.type === "polis/edit")).toEqual([]);
  // The city's host signs it into the card; an empty one takes it off.
  device.seed(CITY, {
    type: "pol/city",
    key: "card",
    to: CITY,
    body: { name: "polis", tagline: "一座做东西的城", asked: Number(ask?.header.at) },
  });
  await apiOf(device, true);
  expect(city(api).tagline).toBe("一座做东西的城");
  device.tick(1000);
  await api.edit("tagline", "");
  expect(city(api).tagline).toBe("");
  await expect(api.edit("tagline", "城".repeat(61))).rejects.toThrow();
});

test("a coordinator switches the services the operator offers; the city's record says so since, and the platforms' keys come with social", async () => {
  const asked: [string, unknown][] = [];
  // A host's svc-switch as it answers: the rows offered, and the choice it followed; svc-social's keys once it runs.
  const rows: { id: string; on: boolean; by?: string; at?: number }[] = [
    { id: "link", on: true },
    { id: "social", on: false },
  ];
  const keys: FakeService = async () => ({
    keys: [
      { name: "clientId", key: "missing", from: "" },
      { name: "clientSecret", key: "missing", from: "" },
    ],
  });
  let device: TestDevice | undefined;
  const switches: FakeService = async (call, input) => {
    asked.push([call, input]);
    if (call === "set") {
      const row = rows.find((r) => r.id === input.id);
      if (!row) throw Object.assign(new Error("switch/set answered 400"), { word: "fixed" });
      row.on = input.on === true;
      row.by = ADA;
      row.at = 20;
      // The host turns the row on or off; the device's service table follows, and says so.
      if (row.id === "social") device?.serve("x", row.on ? keys : undefined);
    }
    return { rows: rows.map((r) => ({ ...r })) };
  };
  device = start(embassy, { me: ADA, services: { switch: switches, link: async () => ({}) } });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  const api = await apiOf(device);
  await settle();
  expect(api.now().switches).toEqual([
    { id: "link", on: true },
    { id: "social", on: false },
  ]);
  expect(api.now().services).toEqual(["link"]);
  expect(api.now().apps).toEqual({});

  // On: the host says the row is on; the platforms' key rows are read as soon as the device has them.
  await api.setService("social", true);
  expect(asked).toContainEqual(["set", { id: "social", on: true }]);
  expect(api.now().switches).toEqual([
    { id: "link", on: true },
    { id: "social", on: true, by: ADA, at: 20 },
  ]);
  await settle();
  expect(api.now().services).toEqual(["link", "social"]);
  expect(api.now().apps?.x).toEqual([
    { name: "clientId", set: false, from: "" },
    { name: "clientSecret", set: false, from: "" },
  ]);

  // A later choice the city signed, held on this device (another coordinator's, on another device): it says the state.
  device.seed(CITY, { type: "pol/svc", key: "link", to: CITY, body: { on: false, by: BOB } });
  await apiOf(device);
  expect(api.now().switches?.find((r) => r.id === "link")).toMatchObject({ id: "link", on: false, by: BOB });

  // Off: the row and its key rows go.
  await api.setService("social", false);
  await settle();
  expect(api.now().services).toEqual(["link"]);
  expect(api.now().apps).toEqual({});

  // Someone who holds no coordinator's office sees no switches, and cannot switch.
  device.as(BOB, []);
  const other = await apiOf(device);
  await settle();
  expect(other.now().switches).toEqual([]);
  await expect(other.setService("social", true)).rejects.toThrow("仅协调者可开关本城的服务");
});

test("a host without the switch service: no switches, and setting one says the host offers none", async () => {
  const device = start(embassy, { me: ADA, services: { link: async () => ({}) } });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  const api = await apiOf(device);
  await settle();
  expect(api.now().switches).toEqual([]);
  await expect(api.setService("social", true)).rejects.toThrow("此主机未提供该服务");
});

test("a row the host's machine cannot start: 网页截图 says the server has no browser, another row says it did not start, and both stay off", async () => {
  const asked: string[] = [];
  const switches: FakeService = async (call, input) => {
    if (call === "set") {
      asked.push(`${String(input.id)} ${String(input.on)}`);
      throw Object.assign(new Error("switch/set answered 400"), { word: "unready" });
    }
    return {
      rows: [
        { id: "shot", on: false },
        { id: "geo", on: false },
      ],
    };
  };
  const device = start(embassy, { me: ADA, services: { switch: switches } });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  const api = await apiOf(device);
  await settle();
  await expect(api.setService("shot", true)).rejects.toMatchObject({
    message: "这台服务器上没有可用于网页截图的浏览器，需由服务器运营者安装后才能开启",
    word: "unready",
  });
  await expect(api.setService("geo", true)).rejects.toMatchObject({
    message: "这项服务在这台服务器上没能启动，需由服务器运营者处理后才能开启",
    word: "unready",
  });
  expect(asked).toEqual(["shot true", "geo true"]);
  expect(api.now().switches).toEqual([
    { id: "shot", on: false },
    { id: "geo", on: false },
  ]);
});

test("with no way to the city, the switches keep what the city's records here say, and switching fails at once", async () => {
  const device = start(embassy, { me: ADA, offline: true, services: { switch: async () => ({ rows: [{ id: "social", on: false }] }) } });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  device.seed(CITY, { type: "pol/svc", key: "social", to: CITY, body: { on: true, by: ADA } });
  const api = await apiOf(device, true);
  await settle();
  // Nothing told by the host yet: no row to switch, and the page opened all the same.
  expect(api.now()).toMatchObject({ settled: true, runs: true, switches: [] });
  await expect(api.setService("social", false)).rejects.toMatchObject({ word: "offline" });
  expect(api.now().switches).toEqual([]);
});
