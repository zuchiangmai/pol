import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SvcFailure } from "@pol/host";
import { ProviderError, type Who } from "@pol/svc-kit";
import {
  buildSiweMessage,
  Config,
  type CredentialStore,
  type Credentials,
  defaultWalletHandle,
  fileCredentials,
  jwtExpMs,
  type SolaApi,
  type SolaOptions,
  signSiweMessage,
  solaApi,
  solaEvent,
  solaProvider,
  walletAddress,
} from "@pol/svc-sola";
import { afterEach, beforeEach, expect, test } from "vitest";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ANA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const CURATOR = "did:zu:eeeeeeeeeeeeeeeeeeeeeeee";
const COORD = "did:zu:dddddddddddddddddddddddd";
const START = Date.UTC(2026, 11, 1, 10, 0, 0);

const config = (over: Record<string, unknown> = {}): Config => {
  const read = Config["~standard"].validate(over);
  if ("issues" in read && read.issues) throw new Error(String(read.issues[0]?.message));
  return (read as { value: Config }).value;
};
const roles: Record<string, Who[]> = { [ANA]: ["resident"], [CURATOR]: ["resident", "curator"], [COORD]: ["resident", "coordinator"] };
const is = (asker: string | undefined, who: Who) => who === "anyone" || (asker !== undefined && (roles[asker] ?? []).includes(who));
const words = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof SvcFailure ? e.word : String(e)),
  );

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-sola-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function memory(): CredentialStore & { value: Credentials | undefined } {
  const store = {
    value: undefined as Credentials | undefined,
    read: () => store.value,
    write: (c: Credentials | undefined) => {
      store.value = c;
    },
  };
  return store;
}

function fakeApi(): SolaApi & { sent: unknown[]; refuse?: number | undefined; placeId?: string } {
  const api: SolaApi & { sent: unknown[]; refuse?: number | undefined; placeId?: string } = {
    sent: [],
    async requestCode(email) {
      api.sent.push(["code", email]);
    },
    async verifyCode(email, code) {
      if (code !== "123456") throw new ProviderError("Social Layer", 401, "wrong code");
      return { token: "sl-token-secret", account: { id: "77", name: email } };
    },
    async create(token, event, roles) {
      if (api.refuse) throw new ProviderError("Social Layer", api.refuse, "no");
      api.sent.push(roles ? ["create", token, event, roles] : ["create", token, event]);
      return { id: "901", status: "pending" };
    },
    async update(token, id, event) {
      api.sent.push(["update", token, id, event]);
      return { id, status: "published" };
    },
    async cancel(token, id) {
      api.sent.push(["cancel", token, id]);
    },
    async place(token, name) {
      api.sent.push(["place", token, name]);
      return api.placeId ?? "";
    },
    async list() {
      return [
        {
          id: "5",
          title: "Hike",
          about: "",
          start: START,
          tz: "Asia/Bangkok",
          place: "Doi Suthep",
          url: "https://sola.day/event/detail/5",
          image: "",
        },
      ];
    },
  };
  return api;
}

function provider(over: Partial<SolaOptions> = {}) {
  return solaProvider({ config: config(), api: fakeApi(), credentials: memory(), is, ...over });
}

const event = { title: "Demo day", about: "Come.", start: START, tz: "Asia/Bangkok", kind: "demoday", url: "https://city.example/e/1" };

test("a coordinator signs the city in; the token is kept, never answered; then events go out", async () => {
  const api = fakeApi();
  const credentials = memory();
  const p = provider({ api, credentials, now: () => 9 });
  expect(await p.call("state", {}, { asker: ANA, to: CITY })).toEqual({ on: false, broken: false });
  expect(await words(p.call("code", { email: "city@example.org" }, { asker: ANA, to: CITY }))).toBe("deny");
  expect(await words(p.call("code", { email: "nope" }, { asker: COORD, to: CITY }))).toBe("bad");
  await p.call("code", { email: "city@example.org" }, { asker: COORD, to: CITY });
  expect(await words(p.call("login", { email: "city@example.org", code: "000000" }, { asker: COORD, to: CITY }))).toBe("refused");
  const login = await p.call("login", { email: "city@example.org", code: "123456" }, { asker: COORD, to: CITY });
  expect(login).toEqual({ account: { id: "77", name: "city@example.org" } });
  expect(credentials.value).toEqual({ token: "sl-token-secret", account: { id: "77", name: "city@example.org" }, at: 9, broken: false });
  const state = await p.call("state", {}, { asker: ANA, to: CITY });
  expect(JSON.stringify(state)).not.toContain("sl-token-secret");

  expect(await words(p.call("push", { group: "3579", event }, { asker: ANA, to: CITY }))).toBe("deny");
  expect(await p.call("push", { group: "3579", event }, { asker: CURATOR, to: CITY })).toEqual({
    id: "901",
    url: "https://sola.day/event/detail/901",
    status: "pending",
  });
  expect(api.sent.at(-1)).toEqual([
    "create",
    "sl-token-secret",
    {
      title: "Demo day",
      content: "Come.",
      start_time: "2026-12-01T10:00:00Z",
      end_time: "2026-12-01T13:00:00Z",
      timezone: "Asia/Bangkok",
      kind: "demoday",
      status: "published",
      external_url: "https://city.example/e/1",
      group_id: "3579",
      visibility: "normal",
    },
  ]);
  await p.call("push", { group: "3579", id: "901", event }, { asker: COORD, to: CITY });
  expect((api.sent.at(-1) as unknown[])[0]).toBe("update");
  expect(((api.sent.at(-1) as unknown[])[3] as Record<string, unknown>).group_id).toBeUndefined();
  await p.call("cancel", { id: "901" }, { asker: COORD, to: CITY });
  expect(api.sent.at(-1)).toEqual(["cancel", "sl-token-secret", "901"]);

  expect((await p.call("pull", { group: "3579" }, { asker: ANA, to: CITY })).events).toHaveLength(1);
  await p.call("logout", {}, { asker: COORD, to: CITY });
  expect(credentials.value).toBeUndefined();
  expect(await words(p.call("push", { group: "3579", event }, { asker: COORD, to: CITY }))).toBe("busy");
});

test("a refused token breaks the account until a coordinator signs in again; Social Layer's no is refused", async () => {
  const api = fakeApi();
  const credentials = memory();
  credentials.write({ token: "t", account: { id: "1", name: "c" }, at: 0, broken: false });
  const p = provider({ api, credentials });
  api.refuse = 422;
  expect(await words(p.call("push", { group: "1", event }, { asker: COORD, to: CITY }))).toBe("refused");
  api.refuse = 401;
  expect(await words(p.call("push", { group: "1", event }, { asker: COORD, to: CITY }))).toBe("busy");
  expect(credentials.value?.broken).toBe(true);
  expect(await p.call("state", {}, { asker: COORD, to: CITY })).toMatchObject({ on: true, broken: true });
  api.refuse = undefined;
  expect(await words(p.call("push", { group: "1", event }, { asker: COORD, to: CITY }))).toBe("busy");
  await p.call("login", { email: "city@example.org", code: "123456" }, { asker: COORD, to: CITY });
  expect(await words(p.call("push", { group: "1", event }, { asker: COORD, to: CITY }))).toBe("ok");
});

test("an event's shape: ends after it starts, omits unknown or unset kinds, and keeps a cover only from its datastore", () => {
  expect(() => solaEvent({ ...event, end: START }, "1")).toThrow(SvcFailure);
  const e = solaEvent({ ...event, kind: "party", image: "https://evil.example/x.png" }, undefined);
  expect(e.kind).toBeUndefined();
  expect(solaEvent({ title: "Open Day", start: START }, undefined).kind).toBeUndefined();
  expect(solaEvent({ title: "Open Day", start: START, kind: "other" }, undefined).kind).toBe("other");
  expect(e.image_url).toBeUndefined();
  expect(solaEvent({ ...event, image: "https://datastore.sola.day/a.png" }, undefined).image_url).toBe("https://datastore.sola.day/a.png");
});

test("the token's file is readable only by the host", () => {
  const store = fileCredentials(join(dir, "sola"), CITY);
  store.write({ token: "t", account: { id: "1", name: "c" }, at: 1, broken: false });
  const file = join(dir, "sola", `${CITY.replace(/:/g, "_")}.json`);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(file, "utf8")).token).toBe("t");
  expect(store.read()?.account.id).toBe("1");
  store.write(undefined);
  expect(store.read()).toBeUndefined();
});

test("Social Layer's HTTP API as V0.2 called it", async () => {
  const seen: { method: string; url: string; auth: string | null; body: unknown }[] = [];
  const answers: unknown[] = [
    { token: "tok", user: { id: 77, name: "City", email: "city@example.org" } },
    { data: { id: 901, status: "published" } },
    {
      data: [
        {
          id: 5,
          title: "Hike",
          content: "Up",
          start_time: "2026-12-01T03:00:00Z",
          end_time: "2026-12-01T06:00:00Z",
          venue: { title: "Doi Suthep" },
        },
      ],
      meta: { next_page: 2 },
    },
    {
      data: [
        { id: 5, title: "Hike", start_time: "2026-12-01T03:00:00Z" },
        { id: 6, title: "Swim", start_time: "2026-12-02T03:00:00Z", timezone: "Asia/Bangkok" },
      ],
      meta: {},
    },
  ];
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    seen.push({
      method: init.method ?? "GET",
      url,
      auth: new Headers(init.headers).get("authorization"),
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(JSON.stringify(answers.shift() ?? {}));
  }) as typeof fetch;
  const api = solaApi("https://api.sola.day/api/v1", "https://sola.day", 1000, fetcher);
  expect(await api.verifyCode("city@example.org", "123456")).toEqual({ token: "tok", account: { id: "77", name: "City" } });
  expect(seen[0]).toMatchObject({ method: "POST", url: "https://api.sola.day/api/v1/auth/verify_code", auth: null });
  expect(await api.create("tok", { title: "x" })).toEqual({ id: "901", status: "published" });
  expect(seen[1]).toMatchObject({
    method: "POST",
    url: "https://api.sola.day/api/v1/events",
    auth: "Bearer tok",
    body: { event: { title: "x" } },
  });
  const events = await api.list({ group: "3579" });
  expect(events.map((e) => [e.id, e.place, e.tz])).toEqual([
    ["5", "Doi Suthep", "UTC"],
    ["6", "", "Asia/Bangkok"],
  ]);
  expect(events[0]).toMatchObject({
    about: "Up",
    start: Date.UTC(2026, 11, 1, 3),
    end: Date.UTC(2026, 11, 1, 6),
    url: "https://sola.day/event/detail/5",
  });
  expect(seen[2]?.url).toBe("https://api.sola.day/api/v1/events?group_id=3579&limit=200&page=1&collection=upcoming");
  expect(seen[3]?.url).toContain("page=2");
});

test("push syncs location via place_id, falls back to content prefix, and sends custom_host role on create", async () => {
  const api = fakeApi();
  api.placeId = "pl-42";
  const credentials = memory();
  credentials.write({ token: "tok", account: { id: "1", name: "c" }, at: 0, broken: false });
  const p = provider({ api, credentials });

  await p.call("push", { group: "3579", event: { ...event, place: "4Seas Garden", host: "Alice" } }, { asker: CURATOR, to: CITY });
  expect(api.sent).toEqual([
    ["place", "tok", "4Seas Garden"],
    [
      "create",
      "tok",
      {
        title: "Demo day",
        content: "Come.",
        start_time: "2026-12-01T10:00:00Z",
        end_time: "2026-12-01T13:00:00Z",
        timezone: "Asia/Bangkok",
        kind: "demoday",
        status: "published",
        external_url: "https://city.example/e/1",
        place_id: "pl-42",
        group_id: "3579",
        visibility: "normal",
      },
      [{ role: "custom_host", item_type: "User", display_name: "Alice" }],
    ],
  ]);

  api.sent.length = 0;
  await p.call("push", { group: "3579", id: "901", event: { ...event, place: "4seas   garden" } }, { asker: CURATOR, to: CITY });
  expect(api.sent).toHaveLength(1);
  expect(api.sent[0]).toMatchObject(["update", "tok", "901", { place_id: "pl-42", content: "Come." }]);

  api.sent.length = 0;
  api.placeId = "";
  await p.call("push", { group: "3579", event: { ...event, place: "Nimman Cafe" } }, { asker: CURATOR, to: CITY });
  expect(api.sent[1]).toMatchObject(["create", "tok", { content: "📍 Nimman Cafe\n\nCome." }]);
  expect((api.sent[1] as unknown[])[2]).not.toHaveProperty("place_id");

  api.sent.length = 0;
  await p.call("push", { group: "3579", event: { ...event, venue: "v7", place: "4Seas Hall" } }, { asker: CURATOR, to: CITY });
  expect(api.sent).toHaveLength(1);
  expect(api.sent[0]).toMatchObject(["create", "tok", { venue_id: "v7", content: "Come." }]);
});

test("solaApi.place calls POST /places and eventOf captures venueId", async () => {
  const seen: { method: string; url: string; body: unknown }[] = [];
  const answers: unknown[] = [
    { data: { id: 88 } },
    { data: [{ id: 5, title: "Hike", start_time: "2026-12-01T03:00:00Z", venue: { id: 12, title: "4Seas Lounge" } }], meta: {} },
  ];
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    seen.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(answers.shift() ?? {}));
  }) as typeof fetch;
  const api = solaApi("https://api.sola.day/api/v1", "https://sola.day", 1000, fetcher);
  expect(await api.place?.("tok", "Rooftop")).toBe("88");
  expect(seen[0]).toEqual({ method: "POST", url: "https://api.sola.day/api/v1/places", body: { place: { name: "Rooftop" } } });
  const list = await api.list({ group: "3579" });
  expect(list[0]).toMatchObject({ id: "5", place: "4Seas Lounge", venueId: "12" });
});

function makeJwt(userId: string, expSec: number): string {
  const hdr = Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url");
  const pay = Buffer.from(JSON.stringify({ user_id: userId, exp: expSec })).toString("base64url");
  return `${hdr}.${pay}.sig`;
}

test("SIWE wallet connect creates a named machine account, keeps the private key secret, and auto-renews near expiry or on 401", async () => {
  const fixedKey = `${"00".repeat(31)}01`;
  expect(walletAddress(fixedKey)).toBe("0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf");

  let clock = Date.UTC(2026, 11, 3, 6, 0, 0);
  let nonces = 0;
  let verifyCount = 0;
  let assignedHandle = "";
  let failFirstCreate401 = false;
  const pushedTokens: string[] = [];

  const base = fakeApi();
  const api: SolaApi = {
    ...base,
    async nonce() {
      nonces += 1;
      return `nonce-${nonces}`;
    },
    async verifyWallet(message, signature) {
      verifyCount += 1;
      expect(message).toContain("sola.day wants you to sign in with your Ethereum account:");
      expect(message).toContain("0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf");
      expect(signature).toMatch(/^0x[0-9a-f]{130}$/);
      const expSec = Math.floor((clock + 30 * 86_400_000) / 1000);
      return {
        token: makeJwt("bot-1", expSec),
        account: { id: "bot-1", name: assignedHandle },
      };
    },
    async ensureHandle(_token, handle, nickname) {
      assignedHandle = handle;
      expect(nickname).toBe("ZuChiangMai · Pol");
      return { id: "bot-1", name: handle };
    },
    async create(token) {
      pushedTokens.push(token);
      if (failFirstCreate401) {
        failFirstCreate401 = false;
        throw new ProviderError("Social Layer", 401, "Unauthorized");
      }
      return { id: "999", status: "published" };
    },
  };

  const credentials = memory();
  const p = provider({
    api,
    credentials,
    now: () => clock,
    generateKey: () => fixedKey,
    cityLabel: () => "ZuChiangMai",
  });

  expect(await words(p.call("connect", {}, { asker: ANA, to: CITY }))).toBe("deny");
  const connected = await p.call("connect", {}, { asker: COORD, to: CITY });
  const expectedHandle = defaultWalletHandle("0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf");
  expect(connected).toEqual({
    account: {
      id: "bot-1",
      name: expectedHandle,
      address: "0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf",
    },
  });
  expect(verifyCount).toBe(1);
  expect(credentials.value?.walletKey).toBe(fixedKey);

  const st = await p.call("state", {}, { asker: COORD, to: CITY });
  expect(JSON.stringify(st)).not.toContain(fixedKey);
  expect(JSON.stringify(st)).not.toContain(credentials.value?.token ?? "missing");
  expect(st).toEqual({
    on: true,
    broken: false,
    account: {
      id: "bot-1",
      name: expectedHandle,
      address: "0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf",
    },
  });

  const firstToken = credentials.value?.token ?? "";
  expect(jwtExpMs(firstToken)).toBe(Math.floor((clock + 30 * 86_400_000) / 1000) * 1000);

  clock += 26 * 86_400_000;
  await p.call("push", { group: "3579", event }, { asker: CURATOR, to: CITY });
  expect(verifyCount).toBe(2);
  expect(pushedTokens.at(-1)).not.toBe(firstToken);

  clock += 1_000;
  failFirstCreate401 = true;
  const before401Token = credentials.value?.token ?? "";
  await p.call("push", { group: "3579", event }, { asker: CURATOR, to: CITY });
  expect(verifyCount).toBe(3);
  expect(pushedTokens.slice(-2)[0]).toBe(before401Token);
  expect(pushedTokens.at(-1)).not.toBe(before401Token);
  expect(credentials.value?.broken).toBe(false);
});

test("solaApi supports GET /auth/nonce, POST /auth/verify_wallet, and PATCH /users/me, and legacy expired JWTs report broken", async () => {
  const seen: { method: string; url: string; auth: string | null; body: unknown }[] = [];
  const expPast = Math.floor(Date.UTC(2026, 10, 14) / 1000);
  const answers: unknown[] = [
    { nonce: "abc123" },
    { token: "wallet-jwt", user: { id: "u9", name: "" } },
    { user: { id: "u9", name: "pol-7e5f4552" } },
  ];
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    seen.push({
      method: init.method ?? "GET",
      url,
      auth: new Headers(init.headers).get("authorization"),
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(JSON.stringify(answers.shift() ?? {}));
  }) as typeof fetch;
  const api = solaApi("https://api.sola.day/api/v1", "https://sola.day", 1000, fetcher);
  expect(await api.nonce?.()).toBe("abc123");
  const msg = buildSiweMessage({
    domain: "sola.day",
    origin: "https://sola.day",
    address: "0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf",
    nonce: "abc123",
    issuedAt: "2026-12-03T06:00:00Z",
  });
  const sig = signSiweMessage(msg, `${"00".repeat(31)}01`);
  expect(await api.verifyWallet?.(msg, sig)).toEqual({ token: "wallet-jwt", account: { id: "u9", name: "" } });
  expect(await api.ensureHandle?.("wallet-jwt", "pol-7e5f4552", "Pol")).toEqual({ id: "u9", name: "pol-7e5f4552" });
  expect(seen.map((s) => [s.method, s.url])).toEqual([
    ["GET", "https://api.sola.day/api/v1/auth/nonce"],
    ["POST", "https://api.sola.day/api/v1/auth/verify_wallet"],
    ["PATCH", "https://api.sola.day/api/v1/users/me"],
  ]);

  const credentials = memory();
  credentials.write({ token: makeJwt("legacy-1", expPast), account: { id: "legacy-1", name: "4seas-admin" }, at: 0, broken: false });
  const p = provider({ credentials, now: () => Date.UTC(2026, 11, 3) });
  expect(await p.call("state", {}, { asker: COORD, to: CITY })).toEqual({
    on: true,
    broken: true,
    account: { id: "legacy-1", name: "4seas-admin" },
  });
  expect(await words(p.call("push", { group: "1", event }, { asker: COORD, to: CITY }))).toBe("busy");
});

test("svc.sola event, group, search-groups, user-groups, and tagged pull proxy Social Layer public reads", async () => {
  const seen: string[] = [];
  const fetcher = (async (url: string) => {
    seen.push(url);
    const u = new URL(url);
    if (u.pathname.endsWith("/groups/42")) {
      return new Response(
        JSON.stringify({
          data: {
            id: 42,
            name: "our-city",
            nickname: "Our City",
            image_url: "https://datastore.sola.day/our-city.png",
            can_publish_event: "member",
            events_count: 12,
            venues: [{ id: "v7", title: "Hall A" }],
            event_tag_list: ["ai", "web3"],
          },
        }),
      );
    }
    if (u.pathname.endsWith("/search")) {
      return new Response(JSON.stringify({ groups: [{ id: 42, name: "our-city", nickname: "Our City" }] }));
    }
    if (u.pathname.endsWith("/users/9/groups")) {
      return new Response(JSON.stringify([{ group: { id: 42, name: "our-city", nickname: "Our City" }, role: "owner", active: true }]));
    }
    if (u.pathname.endsWith("/events/s1")) {
      return new Response(
        JSON.stringify({
          data: {
            id: "s1",
            title: "Builders Night",
            start_time: "2026-12-01T10:00:00Z",
            owner: { id: "u1", nickname: "Builder" },
            event_roles: [{ role: "co_host", item_type: "User", item_id: "u3", display_name: "Co Host" }],
          },
        }),
      );
    }
    if (u.pathname.endsWith("/events/missing")) {
      return new Response("not found", { status: 404 });
    }
    if (u.pathname.endsWith("/events")) {
      return new Response(JSON.stringify({ data: [{ id: "s1", title: "Builders Night", start_time: "2026-12-01T10:00:00Z" }] }));
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const api = solaApi("https://api.sola.day/api/v1", "https://sola.day", 1000, fetcher);
  const p = provider({ api });

  const grp = await p.call("group", { id: "42" }, { asker: ANA, to: CITY });
  expect(grp.group).toMatchObject({ id: "42", venues: [{ id: "v7", name: "Hall A" }], tags: ["ai", "web3"] });

  const found = (await p.call("search-groups", { query: "our" }, { asker: ANA, to: CITY })) as {
    groups: { id: string }[];
  };
  expect(found.groups.map((g) => g.id)).toEqual(["42"]);

  const mine = (await p.call("user-groups", { id: "9" }, { asker: ANA, to: CITY })) as {
    groups: { id: string; role: string }[];
  };
  expect(mine.groups[0]).toMatchObject({ id: "42", role: "owner" });

  const ev = (await p.call("event", { id: "s1" }, { asker: ANA, to: CITY })) as {
    event?: { id: string; full?: boolean; hosts?: { name: string }[] };
  };
  expect(ev.event).toMatchObject({ id: "s1", full: true });
  expect(ev.event?.hosts?.map((h) => h.name)).toEqual(["Builder", "Co Host"]);

  const gone = await p.call("event", { id: "missing" }, { asker: ANA, to: CITY });
  expect(gone).toEqual({ gone: true });

  const pulled = (await p.call("pull", { group: "42", tags: ["ai"] }, { asker: ANA, to: CITY })) as {
    events: { id: string; tags?: string[] }[];
  };
  expect(pulled.events.map((e) => e.id)).toEqual(["s1"]);
  expect(seen.some((url) => url.includes("tags%5B%5D=ai"))).toBe(true);
});

test("push aligns outgoing event tags and title matches against the bound group's event_tag_list", async () => {
  const api = fakeApi();
  let groupReads = 0;
  api.group = async (id) => {
    groupReads += 1;
    return {
      id,
      name: "4seas",
      nickname: "4Seas Community",
      image: "",
      publish: "everyone",
      approval: false,
      timezone: "Asia/Bangkok",
      venues: [],
      tags: ["AI", "Longevity", "Wellness", "Sleep"],
    };
  };
  const credentials = memory();
  credentials.write({ token: "tok", account: { id: "1", name: "c" }, at: 0, broken: false });
  const p = provider({ api, credentials, now: () => 1_000 });

  await p.call(
    "push",
    {
      group: "42",
      event: {
        title: "宏观制度与AI治理 · Sleep Week in Chiang Mai",
        start: START,
        tz: "Asia/Bangkok",
        tags: ["longevity", "custom"],
      },
    },
    { asker: CURATOR, to: CITY },
  );
  const created = (api.sent.at(-1) as unknown[])[2] as Record<string, unknown>;
  expect(created.kind).toBeUndefined();
  expect(created.tags).toEqual(["Longevity", "custom", "AI", "Sleep"]);
  expect(groupReads).toBe(1);

  await p.call(
    "push",
    {
      group: "42",
      id: "901",
      event: {
        title: "Chiang Mai Thai Tea",
        start: START,
        tz: "Asia/Bangkok",
      },
    },
    { asker: CURATOR, to: CITY },
  );
  const updated = (api.sent.at(-1) as unknown[])[3] as Record<string, unknown>;
  expect(updated.tags).toBeUndefined();
  expect(groupReads).toBe(1);
});
