// near: same-network transfer, the host's half. Who sees whom (a network, as
// V0.2 tells one; a code and cells next to each other), the long poll, the
// mailbox, the time an endpoint stays, and the pass the iroh relay asks for.
// The cards are verified by the host: the tests through HTTP run the dev
// profile with real did:zu identities in its directory.

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { profiles } from "@pol/cli";
import { staticKeys } from "@pol/host";
import {
  base64urlDecode,
  base64urlEncode,
  bodyCid,
  createGenesis,
  decode,
  encode,
  type Header,
  type RecordInput,
  ResolveError,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  type Signer,
  secretKeySigner,
  signRecord,
  submitOperation,
} from "@pol/zu";
import { afterEach, expect, test } from "vitest";
import { Config, nearRoutes } from "../src/host.ts";
import { CardCheck, cellsAround, type NearCard, type NearLimits, NearRoom, netOf } from "../src/room.ts";

// ------------------------------------------------- the network, the cells

// What V0.2's server/near.py `net_of` and `around` answer for these (Python 3.14's ipaddress).
const V02_NETS: [string, string, string | null][] = [
  ["8.8.8.8", "", "a397d3c3f42a88b2"],
  ["8.8.8.8", "1.2.3.4", "a397d3c3f42a88b2"],
  ["127.0.0.1", "1.2.3.4", "697bd89f37d9ea59"],
  ["127.0.0.1", "9.9.9.9, 1.2.3.4", "697bd89f37d9ea59"],
  ["127.0.0.1", "", "bf1562755e1f6ce1"],
  ["10.1.2.3", "", "bf1562755e1f6ce1"],
  ["192.168.1.5", "100.64.1.1", "4d7b493c0321c9fe"],
  ["::1", "2a00:1450:4001:80b::200e", "98a29d6ec1bda474"],
  ["127.0.0.1", "2a00:1450:4001:80b:1:2:3:4", "98a29d6ec1bda474"],
  ["127.0.0.1", "2a00:1450:4001:80c::1", "b1bc9b22007f47ab"],
  ["127.0.0.1", "fe80::1%eth0", "bf1562755e1f6ce1"],
  ["127.0.0.1", "::ffff:8.8.4.4", "ffc76d4a37371f17"],
  ["::ffff:127.0.0.1", "8.8.4.4", "ffc76d4a37371f17"],
  ["127.0.0.1", "not an address", null],
  ["127.0.0.1", "1.2.3.4:5678", null],
  ["2001:4860::1", "1.2.3.4", "f025cd3b24ae9e24"],
  ["127.0.0.1", "2001:4860:0:0::", "f025cd3b24ae9e24"],
  ["127.0.0.1", "203.0.113.9", "bf1562755e1f6ce1"],
  ["127.0.0.1", "2600::", "794d4cd2ae77835d"],
];

const V02_AROUND: Record<string, string[]> = {
  w4rqnpj: ["w4rqnnu", "w4rqnnv", "w4rqnny", "w4rqnph", "w4rqnpj", "w4rqnpk", "w4rqnpm", "w4rqnpn", "w4rqnpq"],
  zzzzzzz: ["bpbpbp8", "bpbpbpb", "zzzzzzw", "zzzzzzx", "zzzzzzy", "zzzzzzz"],
  "0000000": ["0000000", "0000001", "0000002", "0000003", "pbpbpbp", "pbpbpbr"],
  s000000: ["7zzzzzz", "ebpbpbp", "ebpbpbr", "kpbpbpb", "kpbpbpc", "s000000", "s000001", "s000002", "s000003"],
  upbpbpb: ["gzzzzzx", "gzzzzzz", "upbpbp8", "upbpbp9", "upbpbpb", "upbpbpc"],
};

test("a network is told as V0.2 told it: X-Forwarded-For's last entry only behind a proxy here, IPv6 by its /64", () => {
  for (const [direct, forwarded, net] of V02_NETS)
    expect([direct, forwarded, netOf(direct, forwarded) ?? null]).toEqual([direct, forwarded, net]);
  // A public peer that says where it forwards for is not believed.
  expect(netOf("8.8.8.8", "1.1.1.1")).toBe(netOf("8.8.8.8", ""));
  expect(netOf("8.8.8.8", "1.1.1.1")).not.toBe(netOf("127.0.0.1", "1.1.1.1"));
});

test("a cell and the 8 around it, as V0.2 counted them, past neither pole and across the date line", () => {
  for (const [cell, around] of Object.entries(V02_AROUND)) expect([cell, [...cellsAround(cell)].sort()]).toEqual([cell, around]);
});

// ------------------------------------------------------------- the room

const NET1 = "1111111111111111";
const NET2 = "2222222222222222";
const LIMITS: NearLimits = { ttlMs: 30_000, waitMs: 50, maxEndpoints: 10, mailPerEndpoint: 3, maxMailTotalBytes: 1 << 20 };
const endpoint = (): string => randomBytes(32).toString("hex");
const fake = (ep: string, id = ep): [NearCard, string] => [
  { header: `header-of-${id}`, body: { endpoint: ep, role: "take", topic: "", name: "" } },
  `cid-${id}`,
];
const seen = async (room: NearRoom, me: string, net: string) =>
  (await room.list(me, "", net))?.peers.map((p) => [p.card.body.endpoint, p.how]);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("the same network and the same code: seen, by network; another network or another code: not", async () => {
  const room = new NearRoom(LIMITS);
  const [a, b, c, d] = [endpoint(), endpoint(), endpoint(), endpoint()];
  room.hold(...fake(a), NET1, "", "");
  room.hold(...fake(b), NET1, "", "");
  room.hold(...fake(c), NET2, "", "");
  room.hold(...fake(d), NET1, "1234", "");
  expect(await seen(room, a, NET1)).toEqual([[b, "net"]]);
  expect(await seen(room, c, NET2)).toEqual([]);
  expect(await seen(room, d, NET1)).toEqual([]);
});

test("the same code and cells next to each other: seen, by place; a cell further away, or no code: not", async () => {
  const room = new NearRoom(LIMITS);
  const [a, b, c, d, e] = [endpoint(), endpoint(), endpoint(), endpoint(), endpoint()];
  room.hold(...fake(a), NET1, "1234", "w4rqnpj");
  room.hold(...fake(b), NET2, "1234", "w4rqnpk"); // one of the 8 around
  room.hold(...fake(c), "3333333333333333", "1234", "w4rqnpr"); // two cells away
  room.hold(...fake(d), "4444444444444444", "", "w4rqnpk"); // no code: only the network counts
  room.hold(...fake(e), "5555555555555555", "1234", ""); // a code but no cell
  expect(await seen(room, a, NET1)).toEqual([[b, "geo"]]);
  expect(await seen(room, b, NET2)).toEqual([[a, "geo"]]);
  expect(await seen(room, d, "4444444444444444")).toEqual([]);
  expect(await seen(room, e, "5555555555555555")).toEqual([]);
  expect(cellsAround("w4rqnpj").has("w4rqnpr")).toBe(false);
});

test("a list waits while nothing changes, and answers at once when a card comes or a word does", async () => {
  const room = new NearRoom({ ...LIMITS, waitMs: 5000 });
  const [a, b, c] = [endpoint(), endpoint(), endpoint()];
  room.hold(...fake(a), NET1, "", "");
  room.hold(...fake(b), NET1, "", "");
  const first = await room.list(a, "", NET1);
  let answered = false;
  const next = room.list(a, first?.v ?? "", NET1).then((x) => {
    answered = true;
    return x;
  });
  await sleep(30);
  expect(answered).toBe(false);
  const t0 = Date.now();
  room.hold(...fake(c), NET1, "", "");
  const changed = await next;
  expect(Date.now() - t0).toBeLessThan(1000);
  expect(changed?.peers.map((p) => p.card.body.endpoint)).toEqual([b, c]);
  expect(changed?.v).not.toBe(first?.v);

  const mail = room.list(a, changed?.v ?? "", NET1);
  expect(room.send(a, { from: b, offer: "sdp" }, 20)).toBe("ok");
  expect((await mail)?.msgs).toEqual([{ from: b, offer: "sdp" }]);
  // Taken: the next list has none, and with nothing changed it answers when the wait is over.
  const quiet = new NearRoom(LIMITS);
  quiet.hold(...fake(a), NET1, "", "");
  const v = (await quiet.list(a, "", NET1))?.v ?? "";
  const t1 = Date.now();
  expect(await quiet.list(a, v, NET1)).toEqual({ here: true, v, peers: [], msgs: [] });
  expect(Date.now() - t1).toBeGreaterThanOrEqual(40);
});

test("a list nobody waits for any more answers nothing and leaves the mail for the next", async () => {
  const room = new NearRoom({ ...LIMITS, waitMs: 5000 });
  const [a, b] = [endpoint(), endpoint()];
  room.hold(...fake(a), NET1, "", "");
  room.hold(...fake(b), NET1, "", "");
  const v = (await room.list(a, "", NET1))?.v ?? "";
  const gone = new AbortController();
  const waiting = room.list(a, v, NET1, gone.signal);
  gone.abort();
  expect(await waiting).toBeUndefined();
  room.send(a, { from: b, ice: null }, 10);
  const dead = new AbortController();
  dead.abort();
  expect(await room.list(a, v, NET1, dead.signal)).toBeUndefined();
  expect((await room.list(a, v, NET1))?.msgs).toEqual([{ from: b, ice: null }]);
});

test("words go only between devices that see each other, at most mailPerEndpoint each, within the room's total", async () => {
  const room = new NearRoom(LIMITS);
  const [a, b, c] = [endpoint(), endpoint(), endpoint()];
  room.hold(...fake(a), NET1, "", "");
  room.hold(...fake(b), NET1, "", "");
  room.hold(...fake(c), NET2, "", "");
  expect(room.send(a, { from: c, offer: 1 }, 10)).toBe("none");
  expect(room.send(c, { from: a, offer: 1 }, 10)).toBe("none");
  expect(room.send(a, { from: endpoint(), offer: 1 }, 10)).toBe("none");
  for (const n of [1, 2, 3, 4, 5]) expect(room.send(a, { from: b, ice: n }, 10)).toBe("ok");
  expect((await room.list(a, "", NET1))?.msgs).toEqual([3, 4, 5].map((n) => ({ from: b, ice: n })));

  const small = new NearRoom({ ...LIMITS, maxMailTotalBytes: 100 });
  small.hold(...fake(a), NET1, "", "");
  small.hold(...fake(b), NET1, "", "");
  expect(small.send(a, { from: b, offer: "x" }, 60)).toBe("ok");
  expect(small.send(b, { from: a, answer: "y" }, 60)).toBe("full");
  await small.list(a, "", NET1); // taken: the room has room again
  expect(small.send(b, { from: a, answer: "y" }, 60)).toBe("ok");
});

test("an endpoint not asked about for ttlMs is gone with its mail; asking keeps it", async () => {
  let now = 1_000_000;
  const room = new NearRoom(LIMITS, () => now);
  const [a, b] = [endpoint(), endpoint()];
  room.hold(...fake(a), NET1, "", "");
  room.hold(...fake(b), NET1, "", "");
  room.send(b, { from: a, offer: "x" }, 10);
  now += 20_000;
  await room.list(a, "", NET1);
  now += 20_000;
  room.sweep();
  expect([room.has(a), room.has(b), room.size]).toEqual([true, false, 1]);
  expect(await room.list(b, "", NET1)).toEqual({ here: false, v: "", peers: [], msgs: [] });
  // Held again, it has no old mail.
  room.hold(...fake(b), NET1, "", "");
  expect((await room.list(b, "", NET1))?.msgs).toEqual([]);
});

test("asking from another network moves the device there", async () => {
  const room = new NearRoom(LIMITS);
  const [a, b] = [endpoint(), endpoint()];
  room.hold(...fake(a), NET1, "", "");
  room.hold(...fake(b), NET2, "", "");
  expect(await seen(room, a, NET1)).toEqual([]);
  expect(await seen(room, b, NET1)).toEqual([[a, "net"]]);
});

const changed = async (room: NearRoom, me: string, v: string, net = NET1, signal?: AbortSignal) => {
  const c = await room.changes(me, v, net, signal);
  return {
    v: c?.v ?? "",
    full: c?.full === true,
    more: c?.more === true,
    add: (c?.add ?? []).map((p) => [p.card.body.endpoint, p.how]),
    gone: c?.gone ?? [],
    msgs: c?.msgs ?? [],
  };
};

test("changes: the whole list first, then only what changed; an answer that did not arrive is told again", async () => {
  const room = new NearRoom({ ...LIMITS, waitMs: 5000 });
  const [a, b, c, d] = [endpoint(), endpoint(), endpoint(), endpoint()];
  room.hold(...fake(a), NET1, "", "");
  room.hold(...fake(b), NET1, "", "");
  room.hold(...fake(c), NET1, "", "");
  room.hold(...fake(d), NET2, "", "");
  const first = await changed(room, a, "");
  expect(first).toMatchObject({
    full: true,
    more: false,
    add: [
      [b, "net"],
      [c, "net"],
    ],
    gone: [],
  });
  // Nothing changed: it waits; a card renewed answers with that card only.
  let answered = false;
  const next = changed(room, a, first.v).then((x) => {
    answered = true;
    return x;
  });
  await sleep(30);
  expect(answered).toBe(false);
  room.hold(...fake(b, "renewed"), NET1, "", "");
  const renewed = await next;
  expect(renewed).toMatchObject({ full: false, add: [[b, "net"]], gone: [] });
  // That answer was lost: asked with the v before it, the same is told again.
  expect(await changed(room, a, first.v)).toMatchObject({ add: [[b, "net"]], gone: [] });
  // Taken, it is not told again; a device leaving is told as gone.
  room.bye(c);
  expect(await changed(room, a, renewed.v)).toMatchObject({ add: [], gone: [c] });
  // A v the host does not know starts the list over.
  expect(await changed(room, a, "nope.1")).toMatchObject({ full: true, add: [[b, "net"]], gone: [] });
  // Moving to another network: what it saw goes, what it sees there comes.
  const moved = await changed(room, a, "", NET2);
  expect(moved).toMatchObject({ full: true, add: [[d, "net"]] });
  expect(await changed(room, b, "")).toMatchObject({ full: true, add: [] });
});

test("changes come a page at a time, within a count and a size", async () => {
  const room = new NearRoom({ ...LIMITS, maxEndpoints: 100, pagePeers: 2, maxAnswerBytes: 1 << 20 });
  const me = endpoint();
  room.hold(...fake(me), NET1, "", "");
  const others = Array.from({ length: 5 }, () => endpoint());
  for (const o of others) room.hold(...fake(o), NET1, "", "");
  const seenNow: string[] = [];
  let v = "";
  let pages = 0;
  for (;;) {
    const page = await changed(room, me, v);
    pages++;
    for (const [ep] of page.add) seenNow.push(ep as string);
    v = page.v;
    if (!page.more) break;
  }
  expect(pages).toBe(3);
  expect(seenNow).toEqual(others);
  // By size: each card is some 150 bytes here; at most 200 bytes go at once, a card at least.
  const small = new NearRoom({ ...LIMITS, maxEndpoints: 100, maxAnswerBytes: 200 });
  small.hold(...fake(me), NET1, "", "");
  for (const o of others) small.hold(...fake(o), NET1, "", "");
  expect((await changed(small, me, "")).add).toHaveLength(1);
});

test("a change wakes only the devices that see it; a network with one code takes only so many devices", async () => {
  const room = new NearRoom({ ...LIMITS, maxEndpoints: 100, maxPerNet: 3, waitMs: 5000 });
  const [a, b, c] = [endpoint(), endpoint(), endpoint()];
  room.hold(...fake(a), NET1, "", "");
  room.hold(...fake(b), NET2, "", "");
  const va = (await changed(room, a, "")).v;
  const vb = (await changed(room, b, "", NET2)).v;
  let bAnswered = false;
  const waitingA = changed(room, a, va);
  void changed(room, b, vb, NET2).then(() => {
    bAnswered = true;
  });
  room.hold(...fake(c), NET1, "", "");
  expect((await waitingA).add).toEqual([[c, "net"]]);
  await sleep(30);
  expect(bAnswered).toBe(false);
  // Three on NET1 with no code: a fourth is turned away; with a code, or one already held, it is taken.
  room.hold(...fake(endpoint()), NET1, "", "");
  expect(room.hold(...fake(endpoint()), NET1, "", "")).toBe("crowded");
  expect(room.hold(...fake(endpoint()), NET1, "1234", "")).toBe("ok");
  expect(room.hold(...fake(a, "again"), NET1, "", "")).toBe("ok");
  room.close();
});

test("a thousand devices behind one network: a change costs a thousand steps and one card each, not a million", async () => {
  const room = new NearRoom({ ...LIMITS, maxEndpoints: 5000, maxPerNet: 5000, waitMs: 60_000 });
  const all = Array.from({ length: 1000 }, () => endpoint());
  for (const ep of all) room.hold(...fake(ep), NET1, "", "");
  // Each takes its whole list once, a page at a time.
  const vs = new Map<string, string>();
  const t0 = performance.now();
  for (const ep of all) {
    let v = "";
    for (;;) {
      const page = await changed(room, ep, v);
      v = page.v;
      if (!page.more) break;
    }
    vs.set(ep, v);
  }
  const firstLists = performance.now() - t0;
  // All of them wait; one renews its card.
  const waits = all.map((ep) => changed(room, ep, vs.get(ep) as string));
  const t1 = performance.now();
  room.hold(...fake(all[0] as string, "renewed"), NET1, "", "");
  const answers = await Promise.all(waits.slice(1));
  const oneChange = performance.now() - t1;
  expect(answers.every((x) => x.add.length === 1 && x.add[0]?.[0] === all[0])).toBe(true);
  expect(oneChange).toBeLessThan(1000);
  expect(firstLists).toBeLessThan(10_000);
  room.close();
  await Promise.all(waits);
});

// ------------------------------------------------- cards, without a host

const CITY = "did:zu:cccccccccccccccccccccccc";
const ANA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";

async function signCard(by: string, signer: Signer, to: string, ep: string, over: Partial<RecordInput> = {}) {
  const body = { endpoint: ep, role: "take" as const, topic: "files", name: "Ana" };
  const h = await signRecord({ by, to, type: "near/card", key: ep, at: Date.now(), body: bodyCid(body), ...over }, signer);
  return { header: base64urlEncode(encode(h)), body };
}

test("a card whose signer's keys cannot be read now is busy, not bad; one verified before is taken without asking", async () => {
  const signer = secretKeySigner(randomSecretKey());
  let asked = 0;
  let down = false;
  const keys = {
    isKeyOf(by: string, pub: string) {
      asked++;
      if (down) throw new ResolveError("unavailable", "the directory does not answer");
      return by === ANA && pub === signer.pub;
    },
  };
  const cards = new CardCheck({ city: CITY, keys });
  const card = await signCard(ANA, signer, CITY, endpoint());
  expect((await cards.check(card)).card).toEqual(card);
  down = true;
  expect((await cards.check(card)).card).toEqual(card);
  expect(asked).toBe(1);
  await expect(cards.check(await signCard(ANA, signer, CITY, endpoint()))).rejects.toMatchObject({ word: "busy" });
});

// --------------------------------------------- the routes, from elsewhere

const config = (over: Partial<Config> = {}): Config => {
  const read = Config["~standard"].validate(over);
  if ("issues" in read && read.issues) throw new Error(String(read.issues[0]?.message));
  return (read as { value: Config }).value;
};

test("from a peer that is not a proxy on this machine: X-Forwarded-For is not believed, and _access is not there", async () => {
  const signer = secretKeySigner(randomSecretKey());
  const cfg = config();
  const room = new NearRoom(cfg);
  const [hold, mail] = nearRoutes({ config: cfg, room, cards: new CardCheck({ city: CITY, keys: staticKeys({ [ANA]: [signer.pub] }) }) });
  const ask = (route: typeof hold, path: string, rest: string, address: string, init: RequestInit) =>
    route?.handle(new Request(`http://city.example/.well-known/${path}`, init), rest, { address }) as Promise<Response>;
  const [a, b] = [endpoint(), endpoint()];
  for (const [ep, xff] of [
    [a, "1.1.1.1"],
    [b, "2.2.2.2"],
  ] as const) {
    const res = await ask(hold, "pol-near", "", "8.8.8.8", {
      method: "POST",
      headers: { "x-forwarded-for": xff },
      body: JSON.stringify({ card: await signCard(ANA, signer, CITY, ep) }),
    });
    expect(await res.json()).toEqual({ ok: true, net: (netOf("8.8.8.8", "") as string).slice(0, 6) });
  }
  expect(await seen(room, a, netOf("8.8.8.8", "") as string)).toEqual([[b, "net"]]);
  const access = (address: string) =>
    ask(mail, "pol-near/_access", "_access", address, { method: "POST", headers: { "x-iroh-nodeid": a } });
  expect((await access("10.0.0.2")).status).toBe(404);
  expect((await access("8.8.8.8")).status).toBe(404);
  expect(await (await access("::1")).text()).toBe("true");
});

// ------------------------------------------------------ through the host

let dir = "";
let host: App | undefined;
let origin = "";
let directory = "";
let city = "";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

async function start(near: Partial<Config> = {}): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), "pol-near-"));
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
        { op: "config", id: "cities", config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "open" } },
        { op: "config", id: "near", config: near },
      ],
    },
  ]);
  city = host.ctx.get("cities")?.city() as string;
}

afterEach(async () => {
  await host?.dispose();
  host = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

type Person = { did: string; signer: Signer };

async function person(): Promise<Person> {
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  await submitOperation(directory, did, op);
  return { did, signer };
}

const card = (who: Person, ep: string, over: Partial<RecordInput> = {}) => signCard(who.did, who.signer, city, ep, over);
const from = (xff?: string): Record<string, string> => (xff ? { "x-forwarded-for": xff } : {});

async function post(body: unknown, xff?: string): Promise<[number, Record<string, unknown>]> {
  const res = await fetch(`${origin}/.well-known/pol-near`, {
    method: "POST",
    headers: { "content-type": "application/json", ...from(xff) },
    body: JSON.stringify(body),
  });
  return [res.status, (await res.json()) as Record<string, unknown>];
}

async function list(
  me: string,
  v = "",
  xff?: string,
): Promise<{ here: boolean; v: string; peers: { card: NearCard; how: string }[]; msgs: unknown[] }> {
  const res = await fetch(`${origin}/.well-known/pol-near?me=${me}&v=${v}`, { headers: from(xff) });
  expect(res.status).toBe(200);
  return res.json() as never;
}

async function send(to: string, word: unknown): Promise<[number, Record<string, unknown>]> {
  const res = await fetch(`${origin}/.well-known/pol-near/${to}`, { method: "POST", body: JSON.stringify(word) });
  return [res.status, (await res.json()) as Record<string, unknown>];
}

async function access(ep: string, headers: Record<string, string> = {}): Promise<[number, string]> {
  const res = await fetch(`${origin}/.well-known/pol-near/_access`, { method: "POST", headers: { "x-iroh-nodeid": ep, ...headers } });
  return [res.status, await res.text()];
}

test("the host holds only a card it verified: signed by a key of its signer, to this city, keyed by its endpoint, signed lately", async () => {
  await start();
  const ana = await person();
  const ep = endpoint();
  const refused = async (c: unknown) => {
    const [status, answer] = await post({ card: c });
    return [status, answer.err];
  };
  expect(await refused(await card(ana, ep, { to: ana.did }))).toEqual([400, "bad"]);
  expect(await refused(await card(ana, ep, { key: endpoint() }))).toEqual([400, "bad"]);
  expect(await refused(await card(ana, ep, { at: Date.now() - 11 * 60_000 }))).toEqual([400, "bad"]);
  expect(await refused(await card(ana, ep, { type: "near/other" }))).toEqual([400, "bad"]);
  // A signature that does not verify.
  const good = await card(ana, ep);
  const h = decode(base64urlDecode(good.header)) as Header;
  const sig = h.sig.slice();
  sig[0] = (sig[0] as number) ^ 1;
  expect(await refused({ ...good, header: base64urlEncode(encode({ ...h, sig })) })).toEqual([400, "bad"]);
  // Signed well, by a key that is not the signer's.
  expect(await refused(await signCard(ana.did, secretKeySigner(randomSecretKey()), city, ep))).toEqual([400, "bad"]);
  // The body changed after signing.
  expect(await refused({ ...good, body: { ...good.body, name: "Ben" } })).toEqual([400, "bad"]);
  expect(await refused({ header: good.header, body: { ...good.body, extra: 1 } })).toEqual([400, "bad"]);
  expect(await post({ card: good, code: "12345" })).toMatchObject([400, { err: "bad" }]);
  expect(await post({ card: good, cell: "w4rqnpa" })).toMatchObject([400, { err: "bad" }]);
  expect(await access(ep)).toEqual([200, "false"]);

  const [status, answer] = await post({ card: good });
  expect([status, answer]).toEqual([200, { ok: true, net: (netOf("127.0.0.1", "") as string).slice(0, 6) }]);
  expect(await access(ep)).toEqual([200, "true"]);
});

test("through the host: who sees whom, a list that waits, the mailbox, bye, and the relay's pass", async () => {
  await start({ waitMs: 5000 });
  const [ana, ben, cai] = [await person(), await person(), await person()];
  const [a, b, c, d] = [endpoint(), endpoint(), endpoint(), endpoint()];
  // From loopback the last entry of X-Forwarded-For is believed: that is where the platform's proxy writes the device's address.
  expect(await post({ card: await card(ana, a) }, "9.9.9.9, 8.8.8.8")).toMatchObject([200, { ok: true }]);
  expect(await post({ card: await card(ben, b) }, "8.8.8.8")).toMatchObject([200, { ok: true }]);
  expect(await post({ card: await card(cai, c) }, "1.1.1.1")).toMatchObject([200, { ok: true }]);
  // In another network, the same code and the cell next to Ben's: seen by place.
  expect(await post({ card: await card(cai, d), code: "1234", cell: "w4rqnpk" }, "2.2.2.2")).toMatchObject([200, { ok: true }]);

  const first = await list(a, "", "8.8.8.8");
  expect([first.here, first.peers.map((p) => [p.card.body.endpoint, p.how])]).toEqual([true, [[b, "net"]]]);
  // The card as Ben's device posted it: each device verifies it again for itself.
  expect(first.peers[0]?.card.body).toEqual({ endpoint: b, role: "take", topic: "files", name: "Ana" });
  expect(typeof first.peers[0]?.card.header).toBe("string");

  // A list that waits answers once Ben moves to a code and a cell next to Cai's other device.
  const waiting = list(b, (await list(b, "", "8.8.8.8")).v, "8.8.8.8");
  await sleep(50);
  expect(await post({ card: await card(ben, b), code: "1234", cell: "w4rqnpj" }, "8.8.8.8")).toMatchObject([200, { ok: true }]);
  expect((await waiting).peers.map((p) => [p.card.body.endpoint, p.how])).toEqual([[d, "geo"]]);
  expect((await list(a, "", "8.8.8.8")).peers).toEqual([]);

  // Words: only between the two that see each other, taken by the next list.
  const v = (await list(d, "", "2.2.2.2")).v;
  const mail = list(d, v, "2.2.2.2");
  await sleep(50);
  expect(await send(d, { from: b, offer: { type: "offer", sdp: "v=0" } })).toEqual([200, { ok: true }]);
  expect((await mail).msgs).toEqual([{ from: b, offer: { type: "offer", sdp: "v=0" } }]);
  expect(await send(a, { from: b, offer: {} })).toEqual([404, { err: "none", detail: expect.any(String) }]);
  expect(await send(d, { from: b, note: "not a word" })).toMatchObject([400, { err: "bad" }]);
  expect(await send(d, { from: "B", ice: {} })).toMatchObject([400, { err: "bad" }]);

  // The relay's pass: only an endpoint held now, and only asked straight from this machine.
  expect(await access(b)).toEqual([200, "true"]);
  expect(await access(b.toUpperCase())).toEqual([200, "true"]);
  expect(await access("", { "x-iroh-endpoint-id": d })).toEqual([200, "true"]);
  expect(await access(endpoint())).toEqual([200, "false"]);
  expect((await access(b, { "x-forwarded-for": "127.0.0.1" }))[0]).toBe(404);

  // bye: gone from the list of the one that saw it, and from the relay.
  const before = (await list(d, "", "2.2.2.2")).v;
  const leaving = list(d, before, "2.2.2.2");
  await sleep(50);
  expect(await post({ bye: b })).toEqual([200, { ok: true }]);
  expect((await leaving).peers).toEqual([]);
  expect(await access(b)).toEqual([200, "false"]);
  expect(await list(b, "", "8.8.8.8")).toEqual({ here: false, v: "", peers: [], msgs: [] });
  expect(await post({ bye: "nobody" })).toMatchObject([400, { err: "bad" }]);
});

test("a full room says so, and still takes a card again from an endpoint it holds", async () => {
  await start({ maxEndpoints: 1 });
  const ana = await person();
  const [a, b] = [endpoint(), endpoint()];
  expect(await post({ card: await card(ana, a) })).toMatchObject([200, { ok: true }]);
  expect(await post({ card: await card(ana, b) })).toEqual([503, { err: "busy", detail: expect.any(String) }]);
  expect(await post({ card: await card(ana, a), code: "0000" })).toMatchObject([200, { ok: true }]);
});

test("a network with as many devices as may see one another turns the next away with 429 crowded; a code lets it in", async () => {
  await start({ maxPerNet: 2 });
  const ana = await person();
  expect(await post({ card: await card(ana, endpoint()) })).toMatchObject([200, { ok: true }]);
  expect(await post({ card: await card(ana, endpoint()) })).toMatchObject([200, { ok: true }]);
  expect(await post({ card: await card(ana, endpoint()) })).toEqual([429, { err: "crowded", detail: expect.any(String) }]);
  expect(await post({ card: await card(ana, endpoint()), code: "1234" })).toMatchObject([200, { ok: true }]);
});

test("an endpoint nobody asks about leaves the room, and the lists of those still there", async () => {
  await start({ ttlMs: 300, waitMs: 5000 });
  const [ana, ben] = [await person(), await person()];
  const [a, b] = [endpoint(), endpoint()];
  await post({ card: await card(ana, a) });
  await post({ card: await card(ben, b) });
  expect((await list(a)).peers).toHaveLength(1);
  // a keeps asking (a list waiting counts); b does not, and goes.
  let v = (await list(a)).v;
  const t0 = Date.now();
  for (;;) {
    const next = await list(a, v);
    if (next.peers.length === 0) break;
    v = next.v;
  }
  expect(Date.now() - t0).toBeLessThan(3000);
  expect(await access(a)).toEqual([200, "true"]);
  expect(await access(b)).toEqual([200, "false"]);
});

test("with the directory out of reach a new card is busy, and one verified before is held again", async () => {
  await start();
  const [ana, ben] = [await person(), await person()];
  const known = await card(ana, endpoint());
  expect(await post({ card: known })).toMatchObject([200, { ok: true }]);
  const unknown = await card(ben, endpoint());
  await host?.loader.update("devdir", { disabled: true });
  await host?.loader.await();
  expect(await post({ card: unknown })).toEqual([503, { err: "busy", detail: expect.any(String) }]);
  expect(await post({ card: known })).toMatchObject([200, { ok: true }]);
});

test("the row is off in pol-host and on in pol-dev; turned off, its endpoints go", async () => {
  const layers: readonly Layer[] = profiles.host.layers;
  expect(layers.flatMap((l) => l.patches).find((p) => p.op === "insert" && p.row.id === "near")).toMatchObject({
    row: { name: "@pol/near/host", disabled: true },
  });
  await start();
  const http = host?.ctx.get("http");
  expect(http?.paths()).toEqual(expect.arrayContaining(["pol-near", "pol-near/"]));
  await host?.loader.update("near", { disabled: true });
  await host?.loader.await();
  expect(http?.paths()).not.toContain("pol-near");
  expect(http?.paths()).not.toContain("pol-near/");
  expect((await fetch(`${origin}/.well-known/pol-near?me=${endpoint()}`)).status).toBe(404);
});
