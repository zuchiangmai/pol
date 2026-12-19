import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SOCIAL_ENTITY_TYPE, SOCIAL_GRANT_TYPE } from "@pol/contract/svc/social";
import { Storage } from "@pol/host";
import { cityKeys, type Who } from "@pol/svc-kit";
import {
  bodyCid,
  type CityState,
  createGenesis,
  encode,
  publicKeyOf,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  rotationKey,
  secretKeySigner,
  signRecord,
  toMultikey,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Config, echoProvider, fileEchoStateStore } from "../src/index.ts";
import {
  type HostCitiesFace,
  type HostEchoSnapshotPayload,
  importLegacyEchoRecords,
  isTargetAuthorized,
  readOrgAutoAccounts,
} from "../src/ledger.ts";

interface Actor {
  readonly did: string;
  readonly signer: ReturnType<typeof secretKeySigner>;
}

async function makeActor(): Promise<Actor> {
  const secret = randomSecretKey();
  const rot = randomRotationSecret("p256");
  const genesis = await createGenesis({
    rotation: rotationKey("p256", rot),
    zuKeys: [toMultikey(publicKeyOf(secret))],
  });
  return { did: genesis.did, signer: secretKeySigner(secret) };
}

async function putSignedRecord(
  storage: Storage,
  actor: Actor,
  city: string,
  type: string,
  key: string,
  body: ValueMap,
  at: number,
): Promise<void> {
  const bCid = bodyCid(body);
  const header = await signRecord(
    {
      by: actor.did,
      to: city,
      type,
      key,
      at,
      prev: [],
      body: bCid,
    },
    actor.signer,
  );
  const person = storage.person(actor.did);
  person.put(recordCid(header), encode(header), header);
  person.putBody(bCid, encode(body));
}

function validConfig(over: Record<string, unknown> = {}): Config {
  const res = Config["~standard"].validate(over) as { value?: Config; issues?: { message: string }[] };
  if (res.issues) throw new Error(res.issues[0]?.message);
  return res.value as Config;
}

function safeSlug(city: string): string {
  return city.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function makeCityFace(city: string, coord: string, residents: readonly string[]): HostCitiesFace {
  const roles = new Map<string, Set<"coordinator" | "curator">>();
  roles.set(coord, new Set(["coordinator"]));
  const st: CityState = {
    residents: new Set(residents),
    roles,
    seatDids: new Map(),
    openSeats: new Map(),
  } as unknown as CityState;
  return {
    state: () => st,
    terms: () => [],
    card: () => ({ name: "ZuChiangMai", about: "Test city" }) as ReturnType<HostCitiesFace["card"]>,
  };
}

let dir: string;
let storage: Storage | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-echo-ledger-"));
});

afterEach(() => {
  storage?.close();
  storage = undefined;
  rmSync(dir, { recursive: true, force: true });
});

test("public visitor reads snapshot and state without auth while mutations require auth and entity grant", async () => {
  const cityActor = await makeActor();
  const coord = await makeActor();
  const operator = await makeActor();
  const outsider = await makeActor();
  const city = cityActor.did;
  const nowMs = Date.UTC(2026, 10, 20, 12, 0, 0);

  storage = new Storage(dir, { now: () => nowMs });
  const cities = makeCityFace(city, coord.did, [coord.did, operator.did, outsider.did]);
  const stateStore = fileEchoStateStore(dir, city);
  const keyStore = cityKeys(dir, city);

  const oauthDir = join(dir, "social", safeSlug(city), "x", safeSlug(city));
  mkdirSync(oauthDir, { recursive: true });
  writeFileSync(
    join(oauthDir, "acc-1.json"),
    JSON.stringify({
      holder: city,
      at: nowMs - 20_000,
      account: {
        id: "acc-1",
        handle: "4seasDeSoc",
        name: "4Seas",
      },
      token: {
        access: "super-secret-oauth-token",
        refresh: "super-secret-refresh-token",
      },
    }),
  );

  await putSignedRecord(
    storage,
    coord,
    city,
    SOCIAL_ENTITY_TYPE,
    "ent-zcm",
    {
      name: "ZuChiangMai",
      since: nowMs - 86_400_000,
      accounts: [{ platform: "x", account: "acc-1" }],
      removed: false,
    },
    nowMs - 10_000,
  );
  await putSignedRecord(
    storage,
    coord,
    city,
    SOCIAL_GRANT_TYPE,
    `x:${city}:acc-1`,
    {
      platform: "x",
      holder: city,
      account: "acc-1",
      shared: true,
      members: [operator.did],
      roles: [],
    },
    nowMs - 9_000,
  );
  await putSignedRecord(
    storage,
    coord,
    city,
    "echo/watch",
    "ent-zcm",
    {
      kind: "creator",
      title: "ZuChiangMai",
      terms: ["ZuChiangMai"],
      handles: [{ pf: "wx", handle: "ZuChiangmai", mode: "auto" }],
    },
    nowMs - 8_000,
  );
  await putSignedRecord(
    storage,
    outsider,
    city,
    "echo/watch",
    "personal-watch",
    {
      kind: "creator",
      title: "Resident Personal",
      did: outsider.did,
      roleLabel: "Person",
      terms: ["Personal"],
      handles: [{ pf: "x", handle: "personal_handle" }],
    },
    nowMs - 7_000,
  );

  const is = (asker: string | undefined, who: Who): boolean => {
    if (who === "anyone") return true;
    if (!asker) return false;
    if (who === "coordinator") return asker === coord.did;
    return asker === coord.did || asker === operator.did || asker === outsider.did;
  };

  let fetchCount = 0;
  const fakeFetch = (async () => {
    fetchCount++;
    const title = fetchCount > 1 ? "Residency Recap Updated" : "Residency Recap";
    return new Response(`<html><head><title>${title}</title></head><body>Great session</body></html>`, { status: 200 });
  }) as typeof fetch;

  const svc = echoProvider({
    city,
    config: validConfig({ autoSyncMs: 0 }),
    keyStore,
    stateStore,
    is,
    storage,
    cities,
    root: dir,
    now: () => nowMs,
    fetcher: fakeFetch,
    checkHostPublic: async () => true,
    autoAccounts: () => (storage ? readOrgAutoAccounts(storage, cities, dir, city) : []),
    canManageTarget: (asker, target) => (storage ? isTargetAuthorized(storage, cities, dir, city, asker, target, nowMs) : false),
  });

  const autoList = readOrgAutoAccounts(storage, cities, dir, city);
  expect(autoList.map((a) => `${a.pf ?? "x"}:${a.handle}`)).toEqual(["x:4seasdesoc", "wx:zuchiangmai"]);

  const anonState = await svc.call("state", {}, { to: city });
  expect(anonState).toBeDefined();

  const anonSnapRes = (await svc.call("snapshot", { zone: "480" }, { to: city })) as { snapshot: string };
  expect(anonSnapRes.snapshot).not.toContain("super-secret");
  const anonSnap = JSON.parse(anonSnapRes.snapshot) as HostEchoSnapshotPayload;
  expect(anonSnap.echo.viewerRole).toBe("visitor");
  expect(anonSnap.echo.steward).toBe(false);
  expect(anonSnap.echo.residents).toEqual([]);
  const anonWatchReports = new Map(anonSnap.echo.watchReports);
  const anonEntity = anonWatchReports.get("ent-zcm");
  expect(anonSnap.echo.watches.filter((w) => w.kind === "creator").map((c) => c.id)).toEqual(["ent-zcm"]);
  expect(anonEntity?.kind).toBe("creator");
  expect(anonEntity?.canManage).toBe(false);
  expect(anonEntity?.kind === "creator" ? anonEntity.handles.map((h) => `${h.pf}:${h.handle}:${h.sourceKind ?? ""}`) : []).toEqual([
    "x:4seasDeSoc:post",
    "wx:ZuChiangmai:public",
  ]);

  await expect(svc.call("putlink", { target: "ent-zcm", url: "https://example.com/recap" }, { to: city })).rejects.toMatchObject({
    word: "deny",
  });
  await expect(svc.call("key", { provider: "bocha", key: "k" }, { to: city })).rejects.toMatchObject({
    word: "deny",
  });
  await expect(
    svc.call("importreels", { target: "ent-zcm", items: [{ key: "ins:ABC123", plays: 100, at: nowMs }] }, { to: city }),
  ).rejects.toMatchObject({ word: "deny" });

  await expect(
    svc.call("putlink", { target: "ent-zcm", url: "https://example.com/recap" }, { asker: outsider.did, to: city }),
  ).rejects.toMatchObject({ word: "deny" });

  const opSnap = JSON.parse(
    ((await svc.call("snapshot", { zone: "0" }, { asker: operator.did, to: city })) as { snapshot: string }).snapshot,
  ) as HostEchoSnapshotPayload;
  expect(opSnap.echo.viewerRole).toBe("resident");
  expect(opSnap.echo.steward).toBe(false);
  expect(opSnap.echo.residents.length).toBeGreaterThanOrEqual(3);
  expect(new Map(opSnap.echo.watchReports).get("ent-zcm")?.canManage).toBe(true);

  const putRes = (await svc.call(
    "putlink",
    { target: "ent-zcm", url: "https://example.com/recap", accountKey: "x:4seasDeSoc" },
    { asker: operator.did, to: city },
  )) as { key: string };
  expect(putRes.key).toBeTruthy();
  expect(stateStore.getMention("ent-zcm", putRes.key)).toMatchObject({
    target: "ent-zcm",
    via: "hand",
    by: operator.did,
    role: "own",
    author: "4seasDeSoc",
  });

  stateStore.upsertMention({
    target: "ent-zcm",
    key: "ins:C9AbCdEf123",
    url: "https://www.instagram.com/reel/C9AbCdEf123/",
    pf: "ins",
    via: "search",
    by: city,
    updatedAt: nowMs - 1000,
    author: "4seasDeSoc",
    role: "own",
    ai: "y",
  });
  const reelsRes = (await svc.call(
    "importreels",
    { target: "ent-zcm", items: [{ key: "ins:C9AbCdEf123", plays: 1500, at: nowMs }] },
    { asker: operator.did, to: city },
  )) as { updated: number };
  expect(reelsRes.updated).toBe(1);
  expect(stateStore.getMention("ent-zcm", "ins:C9AbCdEf123")?.snaps?.at(-1)?.views).toBe(1500);

  const revisitRes = (await svc.call(
    "revisit",
    { target: "ent-zcm", items: [{ key: putRes.key, url: "https://example.com/recap" }] },
    { asker: operator.did, to: city },
  )) as { updated: number };
  expect(revisitRes.updated).toBe(1);
});

test("importLegacyEchoRecords migrates legacy echo/mention and echo/draft records idempotently into SQLite", async () => {
  const cityActor = await makeActor();
  const coord = await makeActor();
  const city = cityActor.did;
  const nowMs = Date.UTC(2026, 10, 21, 8, 0, 0);

  storage = new Storage(dir, { now: () => nowMs });
  const stateStore = fileEchoStateStore(dir, city);

  await putSignedRecord(
    storage,
    cityActor,
    city,
    "echo/mention",
    "x:99887766",
    {
      of: "did:zu:coord~w-legacy",
      targets: ["did:zu:coord~w-legacy", "did:zu:coord~w-shared"],
      url: "https://x.com/zuchiangmai/status/99887766",
      pf: "x",
      via: "search",
      at: nowMs - 3600_000,
      author: "ZuChiangMai",
      role: "own",
      ai: "y",
      quote: "Legacy post preserved across upgrade",
      snaps: [{ at: nowMs - 1800_000, views: 320, n: [["like", 14]] }],
    },
    nowMs - 1000,
  );
  await putSignedRecord(
    storage,
    coord,
    city,
    "echo/draft",
    "did:zu:coord~w-legacy",
    {
      steps: [{ id: "s1", date: "2026-11-20", title: "Opening" }],
      viewpoints: [{ id: "v1", stance: "support", title: "Strong local community" }],
    },
    nowMs - 500,
  );

  importLegacyEchoRecords(storage, city, stateStore);
  expect(stateStore.getMeta("legacy_records_imported")).toBe("1");

  expect(stateStore.getMention("did:zu:coord~w-legacy", "x:99887766")).toMatchObject({
    target: "did:zu:coord~w-legacy",
    pf: "x",
    author: "ZuChiangMai",
    role: "own",
    quote: "Legacy post preserved across upgrade",
  });
  expect(stateStore.getMention("did:zu:coord~w-shared", "x:99887766")?.snaps?.at(-1)?.views).toBe(320);
  expect(stateStore.getDraft("did:zu:coord~w-legacy")?.steps).toHaveLength(1);
  expect(stateStore.getDraft("did:zu:coord~w-legacy")?.viewpoints).toHaveLength(1);

  await putSignedRecord(
    storage,
    cityActor,
    city,
    "echo/mention",
    "x:77777777",
    {
      of: "did:zu:coord~w-legacy",
      url: "https://x.com/zuchiangmai/status/77777777",
      pf: "x",
      via: "search",
    },
    nowMs - 100,
  );
  importLegacyEchoRecords(storage, city, stateStore);
  expect(stateStore.getMention("did:zu:coord~w-legacy", "x:77777777")).toBeUndefined();
});

test("standalone city echo/identity accounts stay visible unlinked, ignore personal actorDid records, and deduplicate across multiple entities with retroactive post attribution", async () => {
  const cityActor = await makeActor();
  const coord = await makeActor();
  const resident = await makeActor();
  const city = cityActor.did;
  const nowMs = Date.UTC(2026, 10, 22, 10, 0, 0);

  storage = new Storage(dir, { now: () => nowMs });
  const cities = makeCityFace(city, coord.did, [coord.did, resident.did]);
  const stateStore = fileEchoStateStore(dir, city);
  const keyStore = cityKeys(dir, city);

  await putSignedRecord(
    storage,
    coord,
    city,
    "echo/identity",
    "acct~x~zuchiangmai",
    {
      pf: "x",
      handle: "ZuChiangMai",
      acct: "acct:zuchiangmai@x.com",
      trust: "steward",
    },
    nowMs - 10_000,
  );
  await putSignedRecord(
    storage,
    resident,
    city,
    "echo/identity",
    "acct~x~personal_guy",
    {
      pf: "x",
      handle: "personal_guy",
      acct: "acct:personal_guy@x.com",
      actorDid: resident.did,
      trust: "self",
    },
    nowMs - 9_000,
  );

  stateStore.upsertMention({
    target: "__accounts__",
    key: "x:1899111111111111111",
    url: "https://x.com/ZuChiangMai/status/1899111111111111111",
    pf: "x",
    via: "search",
    by: city,
    updatedAt: nowMs - 5_000,
    at: nowMs - 6_000,
    author: "ZuChiangMai",
    role: "own",
    ai: "y",
    title: "Early unlinked post",
    snaps: [{ at: nowMs - 5_000, views: 420, n: [["like", 12]] }],
  });

  const is = (asker: string | undefined, who: Who): boolean => {
    if (who === "anyone") return true;
    if (!asker) return false;
    if (who === "coordinator") return asker === coord.did;
    return asker === coord.did || asker === resident.did;
  };

  const svc = echoProvider({
    city,
    config: validConfig({ autoSyncMs: 0 }),
    keyStore,
    stateStore,
    is,
    storage,
    cities,
    root: dir,
    now: () => nowMs,
    autoAccounts: () => (storage ? readOrgAutoAccounts(storage, cities, dir, city) : []),
    canManageTarget: (asker, target) => (storage ? isTargetAuthorized(storage, cities, dir, city, asker, target, nowMs) : false),
  });

  const auto0 = readOrgAutoAccounts(storage, cities, dir, city);
  expect(auto0.map((a) => `${a.target}:${a.pf ?? "x"}:${a.handle}`)).toEqual(["__accounts__:x:zuchiangmai"]);

  const snap0 = JSON.parse(
    ((await svc.call("snapshot", { zone: "0" }, { to: city })) as { snapshot: string }).snapshot,
  ) as HostEchoSnapshotPayload;
  expect(snap0.echo.accounts.map((a) => a.key)).toEqual(["x:zuchiangmai"]);
  expect(snap0.echo.accounts[0]?.entityIds).toEqual([]);
  expect(snap0.echo.accounts[0]?.ownerTitle).toBe("");
  expect(snap0.echo.contents.map((c) => c.title)).toEqual(["Early unlinked post"]);

  await putSignedRecord(
    storage,
    coord,
    city,
    "echo/watch",
    "ent-a",
    {
      kind: "creator",
      title: "Entity A",
      roleLabel: "Organization",
      terms: ["Entity A"],
      handles: [{ pf: "x", handle: "ZuChiangMai" }],
    },
    nowMs - 4_000,
  );
  await putSignedRecord(
    storage,
    coord,
    city,
    "echo/watch",
    "ent-b",
    {
      kind: "creator",
      title: "Entity B",
      roleLabel: "Organization",
      terms: ["Entity B"],
      handles: [{ pf: "x", handle: "ZuChiangMai" }],
    },
    nowMs - 3_000,
  );

  const snap1 = JSON.parse(
    ((await svc.call("snapshot", { zone: "0" }, { to: city })) as { snapshot: string }).snapshot,
  ) as HostEchoSnapshotPayload;
  expect(snap1.echo.accounts).toHaveLength(1);
  expect([...(snap1.echo.accounts[0]?.entityIds ?? [])].sort()).toEqual(["ent-a", "ent-b"]);
  expect([...(snap1.echo.accounts[0]?.entityTitles ?? [])].sort()).toEqual(["Entity A", "Entity B"]);
  expect(snap1.echo.contents).toHaveLength(1);
  expect(snap1.echo.contents[0]?.title).toBe("Early unlinked post");
  expect([...(snap1.echo.contents[0]?.entityIds ?? [])].sort()).toEqual(["ent-a", "ent-b"]);
});

test("snapshot caches serialized JSON, invalidates on ledger, stateStore, or role changes, and omits duplicate untracked watchReports", async () => {
  const cityActor = await makeActor();
  const coord = await makeActor();
  const operator = await makeActor();
  const city = cityActor.did;
  const nowMs = Date.UTC(2026, 10, 23, 10, 0, 0);

  storage = new Storage(dir, { now: () => nowMs });
  const roles = new Map<string, Set<"coordinator" | "curator">>();
  roles.set(coord.did, new Set(["coordinator"]));
  const st: CityState = {
    residents: new Set([coord.did, operator.did]),
    roles,
    seatDids: new Map(),
    openSeats: new Map(),
  } as unknown as CityState;
  const cities: HostCitiesFace = {
    state: () => st,
    terms: () => [],
    card: () => ({ name: "ZuChiangMai", about: "Test city" }) as ReturnType<HostCitiesFace["card"]>,
  };
  const stateStore = fileEchoStateStore(dir, city);
  const keyStore = cityKeys(dir, city);

  const evId = `${coord.did}~untracked-meetup`;
  await putSignedRecord(
    storage,
    coord,
    city,
    "ev/event",
    "untracked-meetup",
    {
      title: "Untracked Meetup",
      start: nowMs - 86_400_000,
      end: nowMs - 82_800_000,
      place: "4Seas",
      about: "Weekly meetup",
    },
    nowMs - 90_000_000,
  );
  await putSignedRecord(storage, coord, city, "ev/review", evId, { ok: true }, nowMs - 89_000_000);

  const is = (asker: string | undefined, who: Who): boolean => {
    if (who === "anyone") return true;
    if (!asker) return false;
    if (who === "coordinator") return roles.get(asker)?.has("coordinator") === true;
    return asker === coord.did || asker === operator.did;
  };

  const svc = echoProvider({
    city,
    config: validConfig({ autoSyncMs: 0 }),
    keyStore,
    stateStore,
    is,
    storage,
    cities,
    root: dir,
    now: () => nowMs,
    autoAccounts: () => (storage ? readOrgAutoAccounts(storage, cities, dir, city) : []),
    canManageTarget: (asker, target) => (storage ? isTargetAuthorized(storage, cities, dir, city, asker, target, nowMs) : false),
  });

  const first = (await svc.call("snapshot", { zone: "0" }, { to: city })) as { snapshot: string };
  const second = (await svc.call("snapshot", { zone: "0" }, { to: city })) as { snapshot: string };
  expect(second.snapshot).toBe(first.snapshot);

  const parsedFirst = JSON.parse(first.snapshot) as HostEchoSnapshotPayload;
  expect(new Map(parsedFirst.echo.reports).has(evId)).toBe(false);
  expect(new Map(parsedFirst.echo.watchReports).has(evId)).toBe(false);
  expect(parsedFirst.echo.untrackedEvents.map((u) => u.id)).toContain(evId);

  await putSignedRecord(
    storage,
    coord,
    city,
    "echo/identity",
    "acct~x~fastcache",
    {
      pf: "x",
      handle: "FastCache",
      acct: "acct:fastcache@x.com",
      trust: "steward",
    },
    nowMs - 5_000,
  );
  const afterLedger = (await svc.call("snapshot", { zone: "0" }, { to: city })) as { snapshot: string };
  expect(afterLedger.snapshot).not.toBe(first.snapshot);
  expect((JSON.parse(afterLedger.snapshot) as HostEchoSnapshotPayload).echo.accounts.map((a) => a.key)).toContain("x:fastcache");

  stateStore.upsertMention({
    target: "__accounts__",
    key: "x:1899555555555555555",
    url: "https://x.com/FastCache/status/1899555555555555555",
    pf: "x",
    via: "search",
    by: city,
    updatedAt: nowMs - 2_000,
    at: nowMs - 3_000,
    author: "FastCache",
    role: "own",
    ai: "y",
    title: "Cache invalidation post",
  });
  const afterState = (await svc.call("snapshot", { zone: "0" }, { to: city })) as { snapshot: string };
  expect(afterState.snapshot).not.toBe(afterLedger.snapshot);
  expect((JSON.parse(afterState.snapshot) as HostEchoSnapshotPayload).echo.contents.map((c) => c.title)).toContain(
    "Cache invalidation post",
  );

  const opBefore = JSON.parse(
    ((await svc.call("snapshot", { zone: "0" }, { asker: operator.did, to: city })) as { snapshot: string }).snapshot,
  ) as HostEchoSnapshotPayload;
  expect(opBefore.echo.steward).toBe(false);

  roles.set(operator.did, new Set(["coordinator"]));
  const opAfter = JSON.parse(
    ((await svc.call("snapshot", { zone: "0" }, { asker: operator.did, to: city })) as { snapshot: string }).snapshot,
  ) as HostEchoSnapshotPayload;
  expect(opAfter.echo.steward).toBe(true);

  stateStore.putJob({
    event: "ent-zcm",
    state: "done",
    at: nowMs - 1_000,
    finishedAt: nowMs - 500,
    calls: 4,
    maxCalls: 40,
    found: 0,
    kept: 0,
    unsure: 0,
    excluded: 0,
    error: "Bluesky: 403 <html><head><title>403 Forbidden</title><link href='//fonts.bunny.net/css' rel='st",
    channels: [
      {
        id: "bsky",
        status: "failed",
        found: 0,
        why: "Bluesky: 403 <html><head><title>403 Forbidden</title><link href='//fonts.bunny.net/css' rel='st",
      },
    ],
    items: [],
  });
  const sanitizedSnap = JSON.parse(
    ((await svc.call("snapshot", { zone: "0" }, { to: city })) as { snapshot: string }).snapshot,
  ) as HostEchoSnapshotPayload;
  const snapJob = new Map(sanitizedSnap.echo.jobs).get("ent-zcm") as {
    error?: string;
    channels: { id: string; why?: string }[];
  };
  expect(snapJob.error).not.toContain("<html");
  expect(snapJob.channels[0]?.why).toContain("403 Forbidden");
  expect(snapJob.channels[0]?.why).not.toContain("<link");
  const directJob = (await svc.call("job", { event: "ent-zcm" }, { to: city })) as {
    job: { error?: string; channels: { id: string; why?: string }[] };
  };
  expect(directJob.job.error).not.toContain("<html");
  expect(directJob.job.channels[0]?.why).not.toContain("<link");
});
