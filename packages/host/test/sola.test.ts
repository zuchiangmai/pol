// sola: signing the city in, sending and reading events, with a fake Social
// Layer; the HTTP calls V0.2 made, with a fake fetch; the token kept in a
// file only the host reads and never in an answer. No call leaves this process.

import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  Config,
  type CredentialStore,
  type Credentials,
  fileCredentials,
  type SolaApi,
  type SolaOptions,
  solaApi,
  solaEvent,
  solaProvider,
} from "../src/plugins/sola.ts";
import { ProviderError, type Who } from "../src/plugins/svc-kit.ts";
import { SvcFailure } from "../src/svc.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ANA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const CURATOR = "did:zu:eeeeeeeeeeeeeeeeeeeeeeee";
const COORD = "did:zu:dddddddddddddddddddddddd";
const START = Date.UTC(2026, 11, 1, 10, 0, 0);

const config = (over: Partial<Config> = {}): Config => {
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

function fakeApi(): SolaApi & { sent: unknown[]; refuse?: number | undefined } {
  const api: SolaApi & { sent: unknown[]; refuse?: number | undefined } = {
    sent: [],
    async requestCode(email) {
      api.sent.push(["code", email]);
    },
    async verifyCode(email, code) {
      if (code !== "123456") throw new ProviderError("Social Layer", 401, "wrong code");
      return { token: "sl-token-secret", account: { id: "77", name: email } };
    },
    async create(token, event) {
      if (api.refuse) throw new ProviderError("Social Layer", api.refuse, "no");
      api.sent.push(["create", token, event]);
      return { id: "901", status: "pending" };
    },
    async update(token, id, event) {
      api.sent.push(["update", token, id, event]);
      return { id, status: "published" };
    },
    async cancel(token, id) {
      api.sent.push(["cancel", token, id]);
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

test("an event's shape: ends after it starts, a kind Social Layer knows, a cover only from its datastore", () => {
  expect(() => solaEvent({ ...event, end: START }, "1")).toThrow(SvcFailure);
  const e = solaEvent({ ...event, kind: "party", image: "https://evil.example/x.png" }, undefined);
  expect(e.kind).toBe("other");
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
