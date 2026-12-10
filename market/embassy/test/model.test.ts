import {
  type ActionOutcome,
  claimCode,
  SEAT_ASSIGN_TYPE,
  SEAT_CLAIM_TYPE,
  SEAT_WITHDRAW_TYPE,
  seatDid,
  seatInviteKey,
  seatKey,
  seatLock,
} from "@pol/app-kit";
import { type FakeService, start, type TestDevice } from "@pol/app-kit/testing";
import { base32Encode, fromHex, hasRole, INVITE_TYPE, ROLE_TYPE, sha256, utf8, type ValueMap } from "@pol/zu";
import { expect, test, vi } from "vitest";
import { cityOf } from "../src/city.ts";
import * as embassy from "../src/index.ts";
import type {
  Embassy,
  EmbassyCity,
  EmbassyInvite,
  EmbassyModel,
  EmbassyRecord,
  EmbassySocialEntityIn,
  EmbassySocialGrantIn,
  EmbassySocialLoginIn,
  SocialPlatform,
} from "../src/model.ts";
import { readTown } from "../src/town.ts";
import { CITY, chained } from "./chain.ts";

const [ADA, BOB, CY, DAN] = ["did:zu:ada", "did:zu:bob", "did:zu:cy", "did:zu:dan"] as const;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

async function unwrap<T>(pending: Promise<ActionOutcome<T>>): Promise<T> {
  const res = await pending;
  if (res.ok) return res.data;
  throw Object.assign(new Error(res.error.messageKey), { code: res.error.code });
}

interface Look {
  readonly sources: EmbassyModel["sources"];
  readonly commands: EmbassyModel["commands"];
  now(): Embassy;
  city(): EmbassyCity | null;
  mine(): readonly EmbassyCity[];
  log(): Embassy["log"];
  keys(): Embassy["keys"];
  invite(): Promise<{ readonly key: string; readonly code: string }>;
  codeOf(inv: EmbassyInvite | undefined): Promise<string | undefined>;
  revoke(inv: EmbassyInvite | undefined): Promise<void>;
  admit(join: EmbassyRecord | undefined): Promise<void>;
  appoint(who: string, kind: "curator" | "inviter", on: boolean): Promise<void>;
  vote(who: string, on: boolean, why?: string): Promise<void>;
  remove(who: string): Promise<void>;
  resign(kind: "coordinator" | "curator" | "inviter"): Promise<void>;
  edit(field: "name" | "tagline" | "about", value: string): Promise<void>;
  setAdmit(mode: "open" | "manual"): Promise<void>;
  logo(src: string): Promise<void>;
  setOpen(on: boolean): Promise<void>;
  setClosed(on: boolean): Promise<void>;
  setKey(kind: string, value: string): Promise<void>;
  probeKey(kind: string): Promise<void>;
  setAppKeys(platform: string, values: Readonly<Record<string, string>>): Promise<void>;
  setService(id: string, on: boolean): Promise<void>;
  createSocialConnectLink(platform: SocialPlatform, origin: string): Promise<{ readonly url: string; readonly state: string }>;
  connectSocialAccount(platform: SocialPlatform, input: EmbassySocialLoginIn): Promise<void>;
  disconnectSocialAccount(platform: SocialPlatform, account: string): Promise<void>;
  setSocialGrant(input: EmbassySocialGrantIn): Promise<void>;
  saveSocialEntity(input: EmbassySocialEntityIn): Promise<string>;
  removeSocialEntity(key: string): Promise<void>;
  revokeGarden(did: string, reason?: string): Promise<void>;
}

async function apiOf(device: TestDevice, away = false): Promise<Look> {
  const model = device.model<EmbassyModel>("embassy");
  if (!away) device.online(true);
  await device.settle();
  await settle();
  const now = (): Embassy => model.sources.embassy.getSnapshot();
  const c = model.commands;
  return {
    sources: model.sources,
    commands: c,
    now,
    city: () => now().city,
    mine: () => (now().runs && now().city ? [now().city as EmbassyCity] : []),
    log: () => now().log,
    keys: () => now().keys,
    invite: () => unwrap(c.invite.run({})),
    codeOf: async (inv) => {
      if (!inv) throw new Error("missing invite");
      return (await unwrap(c.inviteCode.run({ id: inv.id }))).code;
    },
    revoke: async (inv) => {
      if (!inv) throw new Error("missing invite");
      await unwrap(c.revokeInvite.run({ id: inv.id }));
    },
    admit: async (join) => {
      if (!join) throw new Error("missing join");
      await unwrap(c.admit.run({ who: join.by }));
    },
    appoint: async (who, kind, on) => {
      await unwrap(c.appoint.run({ who, kind, on }));
    },
    vote: async (who, on, why) => {
      await unwrap(c.vote.run({ who, on, ...(why !== undefined ? { why } : {}) }));
    },
    remove: async (who) => {
      await unwrap(c.remove.run({ who }));
    },
    resign: async (kind) => {
      await unwrap(c.resign.run({ kind }));
    },
    edit: async (field, value) => {
      await unwrap(c.setSite.run({ [field]: value }));
    },
    setAdmit: async (mode) => {
      await unwrap(c.setSite.run({ admit: mode }));
    },
    logo: async (src) => {
      await unwrap(c.setSite.run({ logo: src }));
    },
    setOpen: async (on) => {
      await unwrap(c.setSite.run({ open: on }));
    },
    setClosed: async (on) => {
      await unwrap(c.setSite.run({ closed: on }));
    },
    setKey: async (kind, value) => {
      await unwrap(c.setKey.run({ kind, value }));
    },
    probeKey: async (kind) => {
      await unwrap(c.probeKey.run({ kind }));
    },
    setAppKeys: async (platform, values) => {
      await unwrap(c.setAppKeys.run({ platform, values }));
    },
    setService: async (id, on) => {
      await unwrap(c.setService.run({ id, on }));
    },
    createSocialConnectLink: (platform, origin) => unwrap(c.createSocialConnectLink.run({ platform, origin })),
    connectSocialAccount: async (platform, input) => {
      await unwrap(c.connectSocial.run({ platform, ...input }));
    },
    disconnectSocialAccount: async (platform, account) => {
      await unwrap(c.disconnectSocial.run({ platform, account }));
    },
    setSocialGrant: async (input) => {
      await unwrap(c.setSocialGrant.run(input));
    },
    saveSocialEntity: async (input) => (await unwrap(c.saveSocialEntity.run(input))).key,
    removeSocialEntity: async (key) => {
      await unwrap(c.removeSocialEntity.run({ key }));
    },
    revokeGarden: async (did, reason) => {
      await unwrap(c.revokeGarden.run({ who: did, ...(reason !== undefined ? { reason } : {}) }));
    },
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
  expect(opened.code).toMatch(new RegExp(`^${made?.cid}\\.[0-9a-f]{32}$`));
  const [inv] = city(api).invites;
  expect(inv).toMatchObject({ by: BOB, used: [], revoked: false, pending: false });
  expect(await api.codeOf(inv)).toBe(opened.code);

  const [cid, secret] = opened.code.split(".") as [string, string];
  chain.role(DAN, { who: DAN, kind: "resident", ok: true, code: fromHex(secret) }, [cid]);
  await apiOf(device);
  const c = city(api);
  expect(c.members.has(DAN)).toBe(true);
  expect(c.invites[0]?.used).toEqual([DAN]);
  expect(admitOf(c, DAN)?.by).toBe(inv?.key);
  expect(api.log().find((e) => e.type === "polis/admit" && e.by === DAN)).toMatchObject({ via: "link", kind: "gate" });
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

  await api.admit(join);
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

  await expect(api.invite()).rejects.toThrow("Only coordinators and inviters can invite.");
  await expect(api.admit(join)).rejects.toThrow();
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
  await expect(api.admit(city(api).pending[0])).rejects.toThrow("Can’t connect");
  expect(city(api).members.has(CY)).toBe(false);

  device.online(true);
  await settle();
  expect(city(api).invites[0]?.pending).toBe(false);
  await api.admit(city(api).pending[0]);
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
  await api.revoke(mine);
  const c = city(api);
  expect(c.invites[0]).toMatchObject({ revoked: true, used: [] });
  expect(api.log().some((e) => e.type === "polis/revoke" && e.by === BOB)).toBe(true);
  expect(device.records(INVITE_TYPE)).toEqual([]);

  device.tick(1000);
  await api.invite();
  device.as(ADA, ["coordinator"]);
  const other = await apiOf(device);
  const open = city(other).invites.find((i) => !i.revoked);
  await expect(other.revoke(open)).rejects.toThrow("Only the person who created this invitation can revoke it.");
  expect(device.records(INVITE_TYPE)).toHaveLength(1);
});

test("unavailable service errors return structured outcomes without mutating state", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.role(CY, { who: CY, kind: "resident", ok: true });
  const api = await apiOf(device);
  const before = device.records(ROLE_TYPE).length;
  await expect(api.setKey("deepseek", "x")).rejects.toThrow("This server doesn’t offer this service.");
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

  await expect(api.vote(CY, true, "她办事稳妥")).rejects.toThrow("This action isn’t supported yet.");
  await api.vote(CY, true);
  let c = city(api);
  expect(c.coords.has(CY)).toBe(false);
  expect(c.motions).toHaveLength(1);
  expect(c.motions[0]).toMatchObject({ kind: "coord", who: CY, on: true, by: ADA, n: 2, need: 2 });
  expect([...(c.motions[0]?.votes ?? [])]).toEqual([ADA]);
  expect(api.log()[0]).toMatchObject({ type: "polis/coord", who: CY, on: true, pending: true });
  await expect(api.vote(CY, true)).rejects.toThrow();

  device.as(BOB, ["coordinator"]);
  device.tick(60_000);
  const bob = await apiOf(device);
  await bob.vote(CY, true);
  c = city(bob);
  expect(c.coords.has(CY)).toBe(true);
  expect(c.motions).toEqual([]);
  expect(c.coordLog.get(CY)).toMatchObject([{ on: true, by: ADA }]);
  const votes = bob.log().filter((e) => e.type === "polis/coord" && e.who === CY);
  expect(votes.map((e) => [e.by, e.approve === true, e.pending === true])).toEqual([
    [BOB, true, false],
    [ADA, false, false],
  ]);
});

test("two coordinators remove a resident by vote: a motion, then the person and their offices are gone, and the log says so", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB, "coordinator");
  chain.resident(CY, "curator");
  const api = await apiOf(device);

  await expect(api.remove(ADA)).rejects.toThrow();
  await api.remove(CY);
  let c = city(api);
  expect(c.members.has(CY)).toBe(true);
  expect(c.motions).toHaveLength(1);
  expect(c.motions[0]).toMatchObject({ kind: "remove", who: CY, on: false, by: ADA, n: 2, need: 2 });
  expect(signedBy(device, ROLE_TYPE, ADA).at(-1)?.body).toEqual({ who: CY, kind: "resident", ok: false });
  expect(api.log()[0]).toMatchObject({ type: "polis/remove", who: CY, pending: true });
  await expect(api.remove(CY)).rejects.toThrow();

  device.as(BOB, ["coordinator"]);
  device.tick(60_000);
  const bob = await apiOf(device);
  await bob.remove(CY);
  c = city(bob);
  expect(c.members.has(CY)).toBe(false);
  expect(c.curators.has(CY)).toBe(false);
  expect(c.motions).toEqual([]);
  const log = bob.log();
  expect(log.filter((e) => e.type === "polis/remove").map((e) => [e.by, e.approve === true, e.pending === true])).toEqual([
    [BOB, true, false],
    [ADA, false, false],
  ]);
  expect(log.some((e) => e.type === "polis/leave" || (e.type === "polis/curator" && e.who === CY && e.on === false))).toBe(false);
});

test("removing one of two coordinators needs only the other's vote", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB, "coordinator");
  const api = await apiOf(device);
  await api.remove(BOB);
  const c = city(api);
  expect(c.members.has(BOB)).toBe(false);
  expect(c.coords.has(BOB)).toBe(false);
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
  await expect(api.resign("coordinator")).rejects.toThrow();
});

test("a record the rules give no effect to changes nothing the view reads", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  chain.resident(DAN);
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
  expect(city(api).name).toBe("清迈");
  device.tick(1000);
  await api.edit("about", "做东西的人的城");
  device.tick(1000);
  await api.logo(LOGO);
  expect(city(api)).toMatchObject({ name: "清迈", about: "做东西的人的城", logo: LOGO });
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

  const asks = signedBy(device, "pol/card", ADA).sort((a, b) => Number(a.header.at) - Number(b.header.at));
  device.seed(CITY, { type: "pol/city", key: "card", to: CITY, body: { name: "清迈", about: "城", asked: Number(asks[1]?.header.at) } });
  await apiOf(device);
  expect(city(api)).toMatchObject({ name: "清迈", about: "城", logo: LOGO });

  device.seed(BOB, { type: "pol/card", key: "b", to: CITY, body: { name: "Bob's" } });
  await apiOf(device);
  expect(city(api).name).toBe("清迈");
  device.as(BOB, []);
  const other = await apiOf(device);
  await expect(other.edit("name", "Bob's")).rejects.toThrow("Only coordinators can change the city profile.");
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
  device.seed(CITY, { type: "pol/keys", key: "ai", to: CITY, body: { by: ADA, on: true } });
  device.seed(CITY, { type: "pol/keys", key: "art", to: CITY, body: { by: ADA, on: true } });
  await apiOf(device);
  expect(
    api
      .log()
      .filter((e) => e.type === "polis/keys")
      .map((e) => [e.what, e.on, e.kind]),
  ).toEqual([
    ["openrouter", true, "server"],
    ["deepseek", true, "server"],
  ]);

  device.as(BOB, []);
  const other = await apiOf(device);
  await settle();
  expect(other.keys()).toEqual({});
  await expect(other.setKey("deepseek", "sk-bob")).rejects.toThrow("Only coordinators can set up keys.");
});

test("a coordinator reads which of the social platforms' application credentials are set, sets and clears them; never a value", async () => {
  const asked: [string, string, unknown][] = [];
  const held: Record<string, Record<string, string>> = { x: {}, ins: {}, fb: {} };
  const names: Record<string, readonly string[]> = {
    x: ["clientId", "clientSecret"],
    ins: ["appId", "appSecret"],
    fb: ["appId", "appSecret"],
  };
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
  const device = start(embassy, { me: ADA, services: { x: social("x"), ins: social("ins"), fb: social("fb") } });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  const api = await apiOf(device);
  await settle();
  expect(api.now().apps).toEqual({
    x: [
      { name: "clientId", set: false, from: "" },
      { name: "clientSecret", set: false, from: "" },
    ],
    ins: [
      { name: "appId", set: false, from: "" },
      { name: "appSecret", set: false, from: "" },
    ],
    fb: [
      { name: "appId", set: false, from: "" },
      { name: "appSecret", set: false, from: "" },
    ],
  });

  await api.setAppKeys("fb", { appId: "fb-id", appSecret: "fb-secret" });
  expect(asked).toContainEqual(["fb", "key", { name: "appId", key: "fb-id" }]);
  expect(asked).toContainEqual(["fb", "key", { name: "appSecret", key: "fb-secret" }]);
  expect(api.now().apps?.fb).toEqual([
    { name: "appId", set: true, from: "city" },
    { name: "appSecret", set: true, from: "city" },
  ]);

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
  await expect(api.setAppKeys("farcaster", { apiKey: "k" })).rejects.toThrow("This server doesn’t offer this service.");

  device.as(BOB, []);
  const other = await apiOf(device);
  await settle();
  expect(other.now().apps).toEqual({});
  await expect(other.setAppKeys("x", { clientId: "b" })).rejects.toThrow("Only coordinators can set up keys.");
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
  expect(city(api).open).toBe(true);

  await api.setOpen(false);
  expect(signedBy(device, "pol/card", ADA)[0]?.body).toEqual({ listed: false });
  expect(city(api).open).toBe(false);
  expect(api.log().find((e) => e.type === "polis/open")).toMatchObject({ by: ADA, open: false, kind: "coord" });

  const [ask] = signedBy(device, "pol/card", ADA);
  device.seed(CITY, { type: "pol/city", key: "card", to: CITY, body: { name: "polis", listed: false, asked: Number(ask?.header.at) } });
  await apiOf(device);
  expect(city(api).open).toBe(false);

  device.online(false);
  device.tick(1000);
  await api.setOpen(true);
  expect(city(api).open).toBe(true);
  const back = signedBy(device, "pol/card", ADA).find((r) => r.body?.listed === true);
  expect(back?.pending).toBe(true);
  device.online(true);
  await settle();

  device.as(BOB, []);
  const other = await apiOf(device);
  await expect(other.setOpen(false)).rejects.toThrow("Only coordinators can change the city profile.");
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
  expect(city(api).closed).toBe(Number(ask?.header.at));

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
  device.seed(BOB, { type: "ev/review", key: `${CY}~e1`, to: CITY, body: { ok: true } });
  device.seed(CY, { type: "ev/review", key: `${CY}~e1`, to: CITY, body: { ok: true } });
  device.tick(1000);
  device.seed(BOB, { type: "ev/review", key: `${CY}~e1`, to: CITY, body: { ok: false, why: "时间冲突" } });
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
  device.seed(BOB, { type: "notice/post", key: "n1", to: CITY, body: { text: "周五停水" } });
  await apiOf(device);
  expect(refresh).not.toHaveBeenCalled();
  expect(api.now()).toBe(before);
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
  expect(api.log().filter((e) => e.type === "polis/edit")).toEqual([]);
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

  device.seed(CITY, { type: "pol/svc", key: "link", to: CITY, body: { on: false, by: BOB } });
  await apiOf(device);
  expect(api.now().switches?.find((r) => r.id === "link")).toMatchObject({ id: "link", on: false, by: BOB });

  await api.setService("social", false);
  await settle();
  expect(api.now().services).toEqual(["link"]);
  expect(api.now().apps).toEqual({});

  device.as(BOB, []);
  const other = await apiOf(device);
  await settle();
  expect(other.now().switches).toEqual([]);
  await expect(other.setService("social", true)).rejects.toThrow("Only coordinators can turn this city’s services on or off.");
});

test("a host without the switch service: no switches, and setting one says the host offers none", async () => {
  const device = start(embassy, { me: ADA, services: { link: async () => ({}) } });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  const api = await apiOf(device);
  await settle();
  expect(api.now().switches).toEqual([]);
  await expect(api.setService("social", true)).rejects.toThrow("This server doesn’t offer this service.");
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
    message: "This server has no browser for web screenshots. The server’s operator needs to install one before this can be turned on.",
    code: "unavailable",
  });
  await expect(api.setService("geo", true)).rejects.toMatchObject({
    message: "This service couldn’t start on this server. The server’s operator needs to fix this before it can be turned on.",
    code: "unavailable",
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
  expect(api.now()).toMatchObject({ settled: true, runs: true, switches: [] });
  await expect(api.setService("social", false)).rejects.toMatchObject({ code: "offline" });
  expect(api.now().switches).toEqual([]);
});

test("a coordinator manages city social accounts in Embassy: one-time Connect Link, credential login, offline-capable grants, and disconnect", async () => {
  const asked: [string, string, unknown][] = [];
  const cityAccounts: Record<"x" | "bsky", { id: string; handle: string; name: string; broken: boolean }[]> = {
    x: [{ id: "x-org-1", handle: "zuchiangmai", name: "ZuChiangMai", broken: false }],
    bsky: [],
  };
  const socialSvc =
    (platform: "x" | "bsky"): FakeService =>
    async (call, input) => {
      asked.push([platform, call, input]);
      if (call === "keys") {
        return platform === "x"
          ? {
              keys: [
                { name: "clientId", key: "ok", from: "city" },
                { name: "clientSecret", key: "ok", from: "city" },
              ],
            }
          : { keys: [] };
      }
      if (call === "state") {
        return {
          on: false,
          broken: false,
          authKind: platform === "x" ? "oauth" : "password",
          queued: 0,
          accounts: [
            { id: `${platform}-personal`, handle: "ada_personal", name: "Ada", owner: "me", broken: false },
            ...cityAccounts[platform].map((a) => ({ ...a, owner: "city" })),
          ],
        };
      }
      if (call === "auth") {
        return { kind: platform === "x" ? "oauth" : "password", state: `state-${platform}-123`, url: "https://x.com/oauth" };
      }
      if (call === "login") {
        const added = {
          id: "did:plc:zuchiangmai",
          handle: String(input.handle ?? "zuchiangmai.bsky.social"),
          name: "ZuChiangMai Bluesky",
          broken: false,
        };
        cityAccounts.bsky = [added];
        return { account: added };
      }
      if (call === "logout") {
        cityAccounts[platform] = cityAccounts[platform].filter((a) => a.id !== input.account);
        return {};
      }
      return {};
    };

  const device = start(embassy, {
    me: ADA,
    services: { x: socialSvc("x"), bsky: socialSvc("bsky") },
  });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  const api = await apiOf(device);
  await settle();

  expect(api.now().services).toEqual(["social"]);
  expect(api.now().socialAccounts).toEqual([{ platform: "x", id: "x-org-1", handle: "zuchiangmai", name: "ZuChiangMai", broken: false }]);

  const link = await api.createSocialConnectLink("x", "https://zuchiangmai.com/");
  expect(link).toEqual({
    state: "state-x-123",
    url: "https://zuchiangmai.com/.well-known/pol-social/connect/x/state-x-123",
  });
  expect(asked).toContainEqual(["x", "auth", { owner: "city", returnTo: "/.well-known/pol-social/handoff" }]);

  await api.connectSocialAccount("bsky", { handle: "zuchiangmai.bsky.social", secret: "app-pw-123" });
  expect(asked).toContainEqual([
    "bsky",
    "login",
    { kind: "password", owner: "city", handle: "zuchiangmai.bsky.social", secret: "app-pw-123" },
  ]);
  expect(api.now().socialAccounts).toHaveLength(2);

  device.online(false);
  await api.setSocialGrant({
    platform: "x",
    account: "x-org-1",
    handle: "zuchiangmai",
    name: "ZuChiangMai",
    members: [BOB],
    roles: ["curator"],
  });
  expect(api.now().socialGrants).toEqual([
    expect.objectContaining({
      platform: "x",
      account: "x-org-1",
      members: [BOB],
      roles: ["curator"],
      pending: true,
    }),
  ]);

  device.online(true);
  await settle();
  expect(api.now().socialGrants?.[0]?.pending).toBe(false);

  await api.disconnectSocialAccount("x", "x-org-1");
  expect(asked).toContainEqual(["x", "logout", { owner: "city", account: "x-org-1" }]);
  expect(api.now().socialAccounts).toEqual([
    {
      platform: "bsky",
      id: "did:plc:zuchiangmai",
      handle: "zuchiangmai.bsky.social",
      name: "ZuChiangMai Bluesky",
      broken: false,
    },
  ]);
  expect(api.now().socialGrants).toEqual([]);

  device.as(BOB, []);
  const other = await apiOf(device);
  await settle();
  expect(other.now().socialAccounts).toEqual([]);
  expect(other.now().socialGrants).toEqual([]);
  await expect(other.createSocialConnectLink("x", "https://zuchiangmai.com")).rejects.toThrow(
    "Only coordinators can manage city social accounts.",
  );
});

test("a platform the host has not answered for is not read yet, and keeps the accounts it had when a later read fails", async () => {
  let xUp = false;
  const xAccounts = [{ id: "x-org-1", handle: "zuchiangmai", name: "ZuChiangMai", owner: "city", broken: false }];
  const bskyAccounts = [
    { id: "did:plc:zuchiangmai", handle: "zuchiangmai.bsky.social", name: "ZuChiangMai", owner: "city", broken: false },
  ];
  const svc =
    (list: readonly ValueMap[], up: () => boolean): FakeService =>
    async (call) => {
      if (call !== "state") return {};
      if (!up()) throw new Error("unreachable");
      return { on: false, broken: false, authKind: "oauth", queued: 0, accounts: list.map((a) => ({ ...a })) };
    };
  const device = start(embassy, { me: ADA, services: { x: svc(xAccounts, () => xUp), bsky: svc(bskyAccounts, () => true) } });
  chained(device).resident(ADA, "coordinator");
  const api = await apiOf(device);
  await settle();

  expect(api.now().socialRead).toEqual(["bsky"]);
  expect(api.now().socialAccounts?.map((a) => a.id)).toEqual(["did:plc:zuchiangmai"]);

  xUp = true;
  await api.connectSocialAccount("bsky", { secret: "app-pw" });
  expect(api.now().socialRead).toEqual(["x", "bsky"]);
  expect(api.now().socialAccounts?.map((a) => a.id)).toEqual(["x-org-1", "did:plc:zuchiangmai"]);

  xUp = false;
  await api.connectSocialAccount("bsky", { secret: "app-pw" });
  expect(api.now().socialRead).toEqual(["x", "bsky"]);
  expect(api.now().socialAccounts?.map((a) => a.id)).toEqual(["x-org-1", "did:plc:zuchiangmai"]);
});

test("a coordinator groups the city's accounts into peer entities, and who may post is set account by account, offline too", async () => {
  const accounts = [
    { id: "x-4seas", handle: "4seas", name: "4seas", owner: "city", broken: false },
    { id: "x-long", handle: "4seas_longevity", name: "Longevity", owner: "city", broken: false },
  ];
  const insAccounts = [{ id: "ins-4seas", handle: "4seas.city", name: "4seas", owner: "city", broken: true }];
  const svc =
    (list: readonly ValueMap[]): FakeService =>
    async (call) =>
      call === "state" ? { on: false, broken: false, authKind: "oauth", queued: 0, accounts: list.map((a) => ({ ...a })) } : {};
  const device = start(embassy, { me: ADA, services: { x: svc(accounts), ins: svc(insAccounts) } });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  chain.resident(CY);
  const api = await apiOf(device);
  await settle();

  const seas = await api.saveSocialEntity({
    name: " 4seas ",
    accounts: [
      { platform: "x", account: "x-4seas" },
      { platform: "ins", account: "ins-4seas" },
    ],
  });
  const long = await api.saveSocialEntity({ name: "Longevity", accounts: [{ platform: "x", account: "x-long" }] });
  expect(api.now().socialEntities?.map((e) => [e.key, e.name, e.accounts.length])).toEqual([
    [seas, "4seas", 2],
    [long, "Longevity", 1],
  ]);
  await expect(api.saveSocialEntity({ name: "Dup", accounts: [{ platform: "x", account: "x-4seas" }] })).rejects.toThrow(
    "This account already belongs to another entity",
  );
  await expect(
    api.saveSocialEntity({
      name: "Two",
      accounts: [
        { platform: "x", account: "x-a" },
        { platform: "x", account: "x-b" },
      ],
    }),
  ).rejects.toThrow("An entity binds one account per platform");

  device.online(false);
  await api.setSocialGrant({ platform: "x", account: "x-4seas", handle: "4seas", members: [BOB], roles: [] });
  await api.setSocialGrant({ platform: "ins", account: "ins-4seas", handle: "4seas.city", members: [CY], roles: ["curator"] });
  const grants = api.now().socialGrants ?? [];
  expect(grants.map((g) => [g.platform, g.account, g.members, g.roles, g.pending])).toEqual([
    ["x", "x-4seas", [BOB], [], true],
    ["ins", "ins-4seas", [CY], ["curator"], true],
  ]);
  device.online(true);
  await settle();

  await api.saveSocialEntity({ key: seas, name: "4seas", accounts: [{ platform: "x", account: "x-4seas" }] });
  expect(api.now().socialEntities?.[0]?.accounts).toEqual([{ platform: "x", account: "x-4seas" }]);
  await api.saveSocialEntity({
    key: long,
    name: "Longevity Lab",
    accounts: [
      { platform: "x", account: "x-long" },
      { platform: "ins", account: "ins-4seas" },
    ],
  });
  const insGrant = (api.now().socialGrants ?? []).find((g) => g.account === "ins-4seas");
  expect(insGrant).toMatchObject({ members: [CY], roles: ["curator"] });
  expect((api.now().socialGrants ?? []).some((g) => g.account === "x-long")).toBe(false);
  expect(api.now().socialEntities?.map((e) => e.name)).toEqual(["4seas", "Longevity Lab"]);

  await api.removeSocialEntity(long);
  expect(api.now().socialEntities?.map((e) => e.key)).toEqual([seas]);
  expect((api.now().socialGrants ?? []).find((g) => g.account === "ins-4seas")?.members).toEqual([CY]);

  device.as(BOB, []);
  const other = await apiOf(device);
  await settle();
  expect(other.now().socialEntities).toEqual([]);
  await expect(other.saveSocialEntity({ name: "Mine", accounts: [] })).rejects.toThrow(
    "Only coordinators can manage city social accounts.",
  );
  await expect(other.setSocialGrant({ platform: "x", account: "x-4seas", members: [BOB], roles: [] })).rejects.toThrow(
    "Only coordinators can manage city social accounts.",
  );
});

test("a reserved visa issued in who is listed here: a claim takes it, and revoking one also removes its garden", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  const api = await apiOf(device);
  const until = device.ctx.clock.now() + 86_400_000;
  const secret = new Uint8Array(32).fill(7);
  const issue = (name: string): string => {
    device.seed(ADA, {
      type: INVITE_TYPE,
      key: seatInviteKey(name),
      to: CITY,
      body: { hash: sha256(secret), seat: seatLock(secret), until },
    });
    const made = device.records(INVITE_TYPE).find((r) => r.header.key === seatInviteKey(name));
    if (!made) throw new Error("no visa seeded");
    return made.cid.toString();
  };

  const alice = issue("alice");
  await apiOf(device);
  expect(city(api).invites.find((i) => i.id === alice)?.seat).toEqual({ name: "alice", until, state: "open" });

  device.tick(1000);
  device.seed(CY, { type: SEAT_CLAIM_TYPE, key: alice, to: CITY, body: { code: claimCode(secret) } });
  await apiOf(device);
  expect(city(api).invites.find((i) => i.id === alice)?.seat).toMatchObject({ state: "claimed", claimer: CY });

  device.tick(1000);
  const other = issue("carol");
  device.seed(ADA, { type: "site/card", key: seatKey(other, "card"), to: CITY, body: { name: "Carol", bio: "", links: [] } });
  device.seed(ADA, { type: "site/card", key: "card", to: CITY, body: { name: "Ada", bio: "", links: [] } });
  await apiOf(device);
  const carol = city(api).invites.find((i) => i.id === other);
  if (!carol) throw new Error("no visa read");
  await api.revoke(carol);
  expect(city(api).invites.find((i) => i.id === other)?.revoked).toBe(true);
  expect(device.records("site/card").map((r) => r.header.key)).toEqual(["card"]);
});

test("embassy lists associated visitors and lets a coordinator take down a visitor garden while refusing residents and non-coordinators", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  const GUEST = "did:zu:hblpxlg6tulswmv624zrestl";
  device.seed(GUEST, { type: "garden/name", key: "lye", to: CITY, body: {} });
  device.seed(GUEST, { type: "site/card", key: "card", to: CITY, body: { name: "Dr. Kim Lye" } });

  const api = await apiOf(device);
  expect(api.now().visitors).toEqual([
    expect.objectContaining({ id: GUEST, handle: "lye", garden: true, services: ["garden", "storage"] }),
  ]);

  await expect(api.revokeGarden?.(BOB)).rejects.toThrow("Residents cannot be revoked here; remove them from the city instead.");

  device.tick(1000);
  await api.revokeGarden?.(GUEST, "duplicate account");
  expect(api.now().visitors).toEqual([]);
  expect(device.records("garden/revoke")).toHaveLength(1);

  device.as(BOB, []);
  const member = await apiOf(device);
  await expect(member.revokeGarden?.(GUEST)).rejects.toThrow("Only coordinators can take down a visitor’s garden.");
});

test("any coordinator can generate an invite link for another coordinator's open reserved visa in Embassy without duplicating invites", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(CY, "coordinator");
  const until = device.ctx.clock.now() + 86_400_000;
  const secret = new Uint8Array(32).fill(9);
  device.seed(CY, {
    type: INVITE_TYPE,
    key: seatInviteKey("dr-lye"),
    to: CITY,
    body: { hash: sha256(secret), seat: seatLock(secret), until },
  });
  const api = await apiOf(device);
  const inv = city(api).invites.find((i) => i.seat?.name === "dr-lye");
  expect(inv).toBeDefined();
  if (!inv) throw new Error("missing seat invite");

  const code = await api.codeOf(inv);
  expect(code).toMatch(/^.+\.[0-9a-f]{32}$/);
  expect(await api.codeOf(inv)).toBe(code);
  expect(city(api).invites.filter((i) => i.seat?.name === "dr-lye")).toHaveLength(1);
  expect(city(api).invites).toHaveLength(1);
});

test("readTown and cityOf agree with CityFold when open reserved visas hold roles and coordinator proposals, then claim, assign, or withdraw", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB, "coordinator");
  const api = await apiOf(device);
  const until = device.ctx.clock.now() + 86_400_000;
  const secretAlice = new Uint8Array(32).fill(11);
  const secretDan = new Uint8Array(32).fill(12);
  const secretEve = new Uint8Array(32).fill(13);
  const secretGhost = new Uint8Array(32).fill(14);

  const openSeat = (name: string, secret: Uint8Array): string => {
    device.seed(ADA, {
      type: INVITE_TYPE,
      key: seatInviteKey(name),
      to: CITY,
      body: { hash: sha256(secret), seat: seatLock(secret), until },
    });
    const rec = device.records(INVITE_TYPE).find((r) => r.header.key === seatInviteKey(name));
    if (!rec) throw new Error(`missing seat ${name}`);
    return rec.cid.toString();
  };

  const aliceCid = openSeat("alice", secretAlice);
  const aliceStandIn = seatDid(aliceCid);
  const danCid = openSeat("dan", secretDan);
  const danStandIn = seatDid(danCid);
  const eveCid = openSeat("eve", secretEve);
  const eveStandIn = seatDid(eveCid);
  const ghostCid = openSeat("ghost", secretGhost);
  const ghostStandIn = seatDid(ghostCid);

  device.tick(1000);
  chain.role(CITY, { who: ghostStandIn, kind: "coordinator", ok: true });
  await apiOf(device);
  let town = await readTown(device.ctx.store, CITY);
  expect(town.state.residents.has(aliceStandIn)).toBe(true);
  expect(hasRole(town.state, ghostStandIn, "coordinator")).toBe(true);
  expect(cityOf(town, [], "city", device.ctx.clock.now()).history.agrees).toBe(true);

  await api.appoint(aliceStandIn, "curator", true);
  device.tick(500);
  await api.appoint(aliceStandIn, "inviter", true);
  device.tick(500);
  await api.vote(aliceStandIn, true);
  device.tick(500);
  await api.appoint(danStandIn, "curator", true);
  device.tick(500);
  await api.appoint(eveStandIn, "curator", true);

  let c = city(api);
  expect(c.members.has(aliceStandIn)).toBe(true);
  expect(c.curators.has(aliceStandIn)).toBe(true);
  expect(c.inviters.has(aliceStandIn)).toBe(true);
  expect(c.motions).toHaveLength(1);
  expect(c.motions[0]).toMatchObject({ kind: "coord", who: aliceStandIn, on: true, n: 2, need: 2 });
  town = await readTown(device.ctx.store, CITY);
  expect(cityOf(town, [], "city", device.ctx.clock.now()).history.agrees).toBe(true);

  device.tick(1000);
  device.seed(CY, { type: SEAT_CLAIM_TYPE, key: aliceCid, to: CITY, body: { code: claimCode(secretAlice) } });
  device.seed(ADA, { type: SEAT_ASSIGN_TYPE, key: danCid, to: CITY, body: { did: DAN } });
  device.seed(ADA, { type: SEAT_WITHDRAW_TYPE, key: eveCid, to: CITY, body: {} });
  await apiOf(device);

  c = city(api);
  expect(c.members.has(aliceStandIn)).toBe(false);
  expect(c.members.has(CY)).toBe(true);
  expect(c.curators.has(CY)).toBe(true);
  expect(c.inviters.has(CY)).toBe(true);
  expect(c.motions).toHaveLength(1);
  expect(c.motions[0]).toMatchObject({ kind: "coord", who: CY, on: true, n: 2, need: 2 });
  expect(c.members.has(DAN)).toBe(true);
  expect(c.curators.has(DAN)).toBe(true);
  expect(c.members.has(eveStandIn)).toBe(false);
  expect(c.curators.has(eveStandIn)).toBe(false);

  town = await readTown(device.ctx.store, CITY);
  expect(town.seatSteps).toHaveLength(3);
  expect(town.state.seatDids.get(aliceStandIn)).toBe(CY);
  expect(town.state.seatDids.get(danStandIn)).toBe(DAN);
  expect(cityOf(town, [], "city", device.ctx.clock.now()).history.agrees).toBe(true);

  device.as(BOB, ["coordinator"]);
  device.tick(60_000);
  const bob = await apiOf(device);
  await bob.vote(CY, true);
  expect(city(bob).coords.has(CY)).toBe(true);
  expect(city(bob).motions).toEqual([]);
  town = await readTown(device.ctx.store, CITY);
  expect(cityOf(town, [], "city", device.ctx.clock.now()).history.agrees).toBe(true);
});

test("socialGrants and quota views resolve did:seat:<cid> to the claiming person on seat/claim", async () => {
  const xSvc: FakeService = async (call) =>
    call === "state"
      ? {
          on: false,
          broken: false,
          authKind: "oauth",
          queued: 0,
          accounts: [{ id: "x-org-1", handle: "zuchiangmai", name: "ZuChiangMai", owner: "city", broken: false }],
        }
      : {};
  let claimedOnServer = false;
  const grantsWritten: ValueMap[] = [];
  const quotaSvc: FakeService = async (call, input) => {
    const targetDid = String(input.did ?? "");
    if (call === "overview") {
      return {
        now: 1_700_000_000_000,
        grants: grantsWritten.length,
        monthMicros: 0,
        meters: [
          {
            key: "ai.tokens",
            service: "ai",
            id: "tokens",
            label: "AI",
            unit: "tokens",
            window: "day",
            perPerson: 1000,
            basePerPerson: 1000,
            overridden: false,
            editable: true,
            grantType: "pol/grant",
            cityUsed: 0,
            full: 0,
          },
        ],
      };
    }
    if (call === "people") {
      const seatKeyDid = grantsWritten[0]?.to;
      const did = typeof seatKeyDid === "string" ? seatKeyDid : ADA;
      return {
        people: [{ did, resident: true, full: [], grants: grantsWritten.length, monthMicros: 0 }],
      };
    }
    if (call === "person") {
      return {
        did: claimedOnServer ? CY : targetDid,
        resident: true,
        meters: [{ key: "ai.tokens", used: 0, limit: 2000, granted: 1000, full: false }],
        grants: grantsWritten.map((g, i) => ({
          id: `g-${i}`,
          type: "pol/grant",
          by: ADA,
          key: `k-${i}`,
          to: String(g.to),
          service: "ai",
          meter: "tokens",
          amount: Number(g.amount ?? 0),
          until: Number(g.until ?? 0),
        })),
      };
    }
    return {};
  };

  const device = start(embassy, { me: ADA, services: { x: xSvc, quota: quotaSvc } });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  const secret = new Uint8Array(32).fill(15);
  const until = device.ctx.clock.now() + 86_400_000;
  device.seed(ADA, {
    type: INVITE_TYPE,
    key: seatInviteKey("alice"),
    to: CITY,
    body: { hash: sha256(secret), seat: seatLock(secret), until },
  });
  const aliceCid = device.records(INVITE_TYPE)[0]?.cid.toString() ?? "";
  const standIn = seatDid(aliceCid);

  const api = await apiOf(device);
  await settle();

  await api.setSocialGrant({ platform: "x", account: "x-org-1", members: [standIn], roles: [] });
  expect(api.now().socialGrants?.[0]?.members).toEqual([standIn]);

  await unwrap(api.commands.quota.run({ refresh: true }));
  const granted = await unwrap(api.commands.grantQuota.run({ who: "@alice", meter: "ai.tokens", amount: 1000, until }));
  expect(granted.who).toBe(standIn);
  const rawGrant = device.records("pol/grant")[0];
  expect(rawGrant?.body).toMatchObject({ to: standIn, amount: 1000 });
  if (rawGrant?.body) grantsWritten.push(rawGrant.body);

  device.tick(1000);
  device.seed(CY, { type: SEAT_CLAIM_TYPE, key: aliceCid, to: CITY, body: { code: claimCode(secret) } });
  await apiOf(device);
  claimedOnServer = true;

  expect(api.now().socialGrants?.[0]?.members).toEqual([CY]);
  const quotaRes = await unwrap(api.commands.quota.run({ refresh: true }));
  expect(quotaRes.people.map((p) => p.did)).toEqual([CY]);
  const personQuota = await unwrap(api.commands.quotaPerson.run({ who: standIn }));
  expect(personQuota.person?.did).toBe(CY);
  expect(personQuota.person?.grants[0]?.to).toBe(CY);
});
