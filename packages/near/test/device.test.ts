// 同网, `ctx.near` (near.ts): the card is signed and posted before the
// endpoint starts; only devices whose card checks here, for this city and this
// topic, are listed; the host is asked again with its fingerprint and given
// the card again when it has forgotten it; a send waits a moment for a direct
// channel and otherwise goes by the relay; what an unlisted device sends is
// dropped; a session says bye when it closes, with the app or the service.
// The host and the iroh module are stand-ins: what goes over the wire is the
// fixed protocol of /.well-known/pol-near.

import { guarded } from "@pol/boot/sandbox";
import { CityService, KeyService, LinkService, MemoryDb, RecordClient } from "@pol/device";
import {
  base64urlDecode,
  base64urlEncode,
  bodyCid,
  decodeHeader,
  encode,
  fromHex,
  type Header,
  type Signer,
  secretKeySigner,
  signRecord,
  utf8,
} from "@pol/zu";
import { Context, type Fiber } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { ALICE, alice, BOB, bob, CITY, LINK, STORE } from "../../device/test/rig.ts";
import {
  type NearArrival,
  type NearConfig,
  NearError,
  type NearModule,
  type NearNode,
  type NearPeer,
  NearService,
  type NearSession,
} from "../src/device.ts";

// RFC 8032 test key 3: public, never for real data.
const carol = secretKeySigner(fromHex("c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7"));
const CAROL = "did:zu:carolcarolcarolcarolcaro";
const OTHER_CITY = "did:zu:otherotherotherotherothe";
const KEYS: Record<string, string[]> = { [ALICE]: [alice.pub], [BOB]: [bob.pub], [CAROL]: [carol.pub] };
const CONFIG: NearConfig = { module: "/near/near.js", directMs: 2_500, retryMs: 20, pollMs: 5_000 };
/** This device's first endpoint: the stand-in module makes key n into n repeated. */
const ME = "01".repeat(32);
const ep = (byte: string): string => byte.repeat(32);

const json = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

interface Posted {
  readonly card?: { readonly header: string; readonly body: Record<string, string> };
  readonly code?: string;
  readonly cell?: string;
  readonly bye?: string;
}

/** The city's host as far as /.well-known/pol-near goes: it keeps what it is told and answers polls as the test says. */
class FakeHost {
  readonly posts: Posted[] = [];
  readonly polls: URLSearchParams[] = [];
  readonly says: { readonly to: string; readonly msg: Record<string, unknown> }[] = [];
  refuse = false;
  /** The network already has as many devices as may see one another (host.ts "crowded"). */
  crowded = false;
  private readonly answers: unknown[] = [];
  private readonly waiting = new Set<(answer: unknown) => void>();

  private readonly log: string[];

  constructor(log: string[]) {
    this.log = log;
  }

  /** The answer to the next poll, or to the one waiting now. */
  answer(value: unknown): void {
    const [first] = this.waiting;
    if (first) {
      this.waiting.delete(first);
      first(value);
    } else this.answers.push(value);
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/.well-known/pol-near" && request.method === "POST") {
      const body = (await request.json()) as Posted;
      this.posts.push(body);
      this.log.push(body.bye ? "bye" : "card");
      if (this.crowded && !body.bye) return json({ err: "crowded", detail: "too many devices on this network see one another" }, 429);
      return this.refuse ? json({ err: "bad" }, 400) : json({ ok: true, net: "n1" });
    }
    if (url.pathname === "/.well-known/pol-near" && request.method === "GET") {
      this.polls.push(url.searchParams);
      if (this.answers.length > 0) return json(this.answers.shift());
      // A long poll: held until the test answers, or the device gives up.
      return new Promise((resolve, reject) => {
        const give = (value: unknown): void => resolve(json(value));
        this.waiting.add(give);
        request.signal.addEventListener("abort", () => {
          this.waiting.delete(give);
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    }
    if (url.pathname.startsWith("/.well-known/pol-near/") && request.method === "POST") {
      this.says.push({ to: url.pathname.split("/").at(-1) ?? "", msg: (await request.json()) as Record<string, unknown> });
      return json({ ok: true });
    }
    return new Response("not found", { status: 404 });
  }
}

/** wasm/near's endpoint as a stand-in: what it was asked to send, and what the test hands it. */
class FakeNode implements NearNode {
  readonly sent: { readonly to: string; readonly direct: boolean; readonly data: Uint8Array }[] = [];
  closed = false;
  private readonly inbox: { from: string; data: Uint8Array; via: string }[] = [];
  private readonly takers: { resolve(got: { from: string; data: Uint8Array; via: string }): void; reject(err: Error): void }[] = [];

  readonly endpoint: string;
  readonly relay: string;

  constructor(endpoint: string, relay: string) {
    this.endpoint = endpoint;
    this.relay = relay;
  }

  datagram(): void {}

  next(): Promise<{ from: string; data: Uint8Array; via: string }> {
    if (this.closed) return Promise.reject(new Error("closed"));
    const got = this.inbox.shift();
    if (got) return Promise.resolve(got);
    return new Promise((resolve, reject) => this.takers.push({ resolve, reject }));
  }

  /** Something arrives from `from`, as iroh would give it. */
  push(from: string, data: Uint8Array, via = "relay"): void {
    const taker = this.takers.shift();
    if (taker) taker.resolve({ from, data, via });
    else this.inbox.push({ from, data, via });
  }

  async send(to: string, direct: boolean, data: Uint8Array): Promise<string> {
    this.sent.push({ to, direct, data });
    return direct ? "direct" : "relay";
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const taker of this.takers.splice(0)) taker.reject(new Error("closed"));
  }
}

interface Rig {
  readonly ctx: Context;
  readonly host: FakeHost;
  /** What happened, in order: "card", "start", "bye". */
  readonly log: string[];
  readonly nodes: FakeNode[];
  readonly near: Fiber;
  /** How many times the module was loaded. */
  loads(): number;
  online(up: boolean): void;
}

let rigs: Rig[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const r of rigs) await r.ctx.fiber.dispose();
  rigs = [];
});

async function device(options: { offline?: boolean; nobody?: boolean; config?: Partial<NearConfig> } = {}): Promise<Rig> {
  const log: string[] = [];
  const host = new FakeHost(log);
  const nodes: FakeNode[] = [];
  let loads = 0;
  let up = !options.offline;
  let made = 0;
  const module: NearModule = {
    new_key: () => {
      made += 1;
      return new Uint8Array(32).fill(made);
    },
    id_of: (secret) => (secret[0] ?? 0).toString(16).padStart(2, "0").repeat(32),
    Near: {
      start: async (relay, _send, secret) => {
        log.push("start");
        const node = new FakeNode(module.id_of(secret), relay);
        nodes.push(node);
        return node;
      },
    },
  };
  const ctx = new Context();
  ctx.on("link/fetch", (request) => (up ? host.handle(request) : Promise.reject(new TypeError("fetch failed"))));
  ctx.on("store/is-key", async (by, pub) => (KEYS[by] ?? []).includes(pub));
  ctx.on("store/db", () => new MemoryDb());
  ctx.on("near/module", () => {
    loads += 1;
    return Promise.resolve(module);
  });
  await ctx.plugin(KeyService, { sensitive: [] });
  if (!options.nobody) ctx.keys.load({ did: ALICE, signer: alice });
  await ctx.plugin(LinkService, LINK);
  await ctx.plugin(RecordClient, STORE);
  await ctx.plugin(CityService, { city: CITY, label: "本城", freshMs: 5_000 });
  const near = ctx.intercept("keys", { types: ["near/card"] }).plugin(NearService, { ...CONFIG, ...options.config });
  await near;
  const r: Rig = {
    ctx,
    host,
    log,
    nodes,
    near,
    loads: () => loads,
    online: (next) => {
      up = next;
    },
  };
  rigs.push(r);
  return r;
}

/** An app, through the compartment's facade, whose row grants these topics; its ctx.near, and its fiber. */
async function app(ctx: Context, topics?: readonly string[]): Promise<{ near: NearService; fiber: Fiber }> {
  let near!: NearService;
  const row = topics === undefined ? ctx : ctx.intercept("near", { topics });
  const fiber = row.plugin(
    guarded(
      {
        inject: { optional: ["near"] },
        apply(c: Context) {
          near = c.near;
        },
      },
      "local",
    ),
  );
  await fiber;
  return { near, fiber };
}

/** Opens a session for 在地传输, keeping what it is told. */
async function open(near: NearService): Promise<{ session: NearSession; peers: (readonly NearPeer[])[]; got: NearArrival[] }> {
  const peers: (readonly NearPeer[])[] = [];
  const got: NearArrival[] = [];
  const session = await near.open("take", { topic: "local", onPeers: (list) => peers.push(list), onGot: (x) => got.push(x) });
  return { session, peers, got };
}

/** Waits for `done`, by the clock that a test's Date.now does not move. */
async function until(done: () => boolean, ms = 2_000): Promise<void> {
  const end = performance.now() + ms;
  while (!done()) {
    if (performance.now() > end) throw new Error("waited too long");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

interface CardBody {
  endpoint: string;
  role: string;
  topic: string;
  name: string;
}

/** A card as another device posts it, signed by `signer` as `by`; `over` changes what the header says. */
async function cardOf(
  signer: Signer,
  by: string,
  body: CardBody,
  over: { to?: string; at?: number; key?: string; type?: string; bodyCid?: CardBody } = {},
): Promise<{ header: string; body: CardBody }> {
  const header = await signRecord(
    {
      by,
      to: over.to ?? CITY,
      type: over.type ?? "near/card",
      key: over.key ?? body.endpoint,
      at: over.at ?? Date.now(),
      prev: [],
      body: bodyCid({ ...(over.bodyCid ?? body) }),
    },
    signer,
  );
  return { header: base64urlEncode(encode(header)), body };
}

const take = (endpoint: string, name: string, topic = "local"): CardBody => ({ endpoint, role: "take", topic, name });

function header(card: { readonly header: string } | undefined): Header {
  const read = decodeHeader(base64urlDecode(card?.header ?? ""));
  if (typeof read === "string") throw new Error(read);
  return read;
}

test("the card is signed and posted before the endpoint starts, on the city's relay; it is never written; close says bye", async () => {
  const r = await device();
  const { near } = await app(r.ctx, ["local"]);
  const { session } = await open(near);
  expect(r.log).toEqual(["card", "start"]);
  expect(r.loads()).toBe(1);
  expect(r.nodes[0]?.relay).toBe("http://host.test/");
  const posted = r.host.posts[0];
  expect(posted?.code).toBe("");
  expect(posted?.cell).toBe("");
  expect(posted?.card?.body).toEqual({ endpoint: ME, role: "take", topic: "local", name: "" });
  const card = header(posted?.card);
  expect(card).toMatchObject({ type: "near/card", by: ALICE, to: CITY, key: ME, prev: [] });
  expect(card.body?.equals(bodyCid(posted?.card?.body ?? {}))).toBe(true);
  expect(Math.abs(Number(card.at) - Date.now())).toBeLessThan(5_000);
  expect(await r.ctx.store.verify(card)).toBe(true);
  expect(await r.ctx.store.query({ type: "near/card" })).toEqual([]);
  // It asks the host who is here, as this endpoint.
  await until(() => r.host.polls.length > 0);
  expect(r.host.polls[0]?.get("me")).toBe(ME);
  // It asks for what changed since nothing: the whole list, as changes.
  expect(r.host.polls[0]?.get("d")).toBe("");

  await session.close();
  await until(() => r.log.includes("bye"));
  expect(r.host.posts.at(-1)).toEqual({ bye: ME });
  expect(r.nodes[0]?.closed).toBe(true);
  await expect(session.send(ep("bb"), utf8("hi"))).rejects.toMatchObject({ word: "gone" });

  // A second session loads nothing again, and has an endpoint of its own.
  const second = await open(near);
  expect(r.loads()).toBe(1);
  expect(r.host.posts.at(-1)?.card?.body.endpoint).toBe("02".repeat(32));
  await second.session.close();
});

test("the card carries the person's own name: the name on their newest site/card in this city", async () => {
  const r = await device();
  let store!: RecordClient;
  await r.ctx.intercept("keys", { types: ["site/card"] }).plugin({
    name: "garden",
    inject: ["store"],
    apply(c: Context) {
      store = c.store;
    },
  });
  await store.write({ type: "site/card", key: "card", to: CITY, body: { name: "Ann", bio: "", links: [] } });
  await store.write({ type: "site/card", key: "card", to: CITY, body: { name: "Ada", bio: "", links: [] } });
  const { near } = await app(r.ctx, ["local"]);
  const { session } = await open(near);
  expect(r.host.posts[0]?.card?.body.name).toBe("Ada");
  await session.close();
});

test("only devices whose card checks are listed: this city, this topic, fresh, signed by their DID's key, not this device or this person", async () => {
  const r = await device();
  const { near } = await app(r.ctx, ["local"]);
  const { session, peers } = await open(near);
  const now = Date.now();
  r.host.answer({
    here: true,
    v: "1",
    msgs: [],
    peers: [
      { card: await cardOf(bob, BOB, take(ep("bb"), "Bob")), how: "net" },
      { card: await cardOf(carol, CAROL, { ...take(ep("cc"), "Carol"), role: "give" }), how: "geo" },
      // Signed with another key than the DID's.
      { card: await cardOf(alice, BOB, take(ep("d1"), "Mallory")), how: "net" },
      // For another city.
      { card: await cardOf(bob, BOB, take(ep("d2"), "Bob"), { to: OTHER_CITY }), how: "net" },
      // Another topic.
      { card: await cardOf(bob, BOB, take(ep("d3"), "Bob", "log")), how: "net" },
      // This device's own endpoint, and this person on another device.
      { card: await cardOf(bob, BOB, take(ME, "Bob")), how: "net" },
      { card: await cardOf(alice, ALICE, take(ep("d4"), "Ada")), how: "net" },
      // Stale, or from too far ahead.
      { card: await cardOf(bob, BOB, take(ep("d5"), "Bob"), { at: now - 11 * 60_000 }), how: "net" },
      { card: await cardOf(bob, BOB, take(ep("d6"), "Bob"), { at: now + 11 * 60_000 }), how: "net" },
      // A body that is not the one the header names, a key that is not the endpoint, another type.
      { card: await cardOf(bob, BOB, take(ep("d7"), "Bob"), { bodyCid: take(ep("d7"), "Alice") }), how: "net" },
      { card: await cardOf(bob, BOB, take(ep("d8"), "Bob"), { key: ep("d9") }), how: "net" },
      { card: await cardOf(bob, BOB, take(ep("da"), "Bob"), { type: "near/note" }), how: "net" },
      // Not a card at all.
      { card: { header: "!!!", body: take(ep("db"), "Bob") }, how: "net" },
      "nonsense",
    ],
  });
  await until(() => peers.length > 0);
  expect(peers[0]).toEqual([
    { endpoint: ep("bb"), who: BOB, name: "Bob", role: "take", topic: "local", how: "net" },
    { endpoint: ep("cc"), who: CAROL, name: "Carol", role: "give", topic: "local", how: "geo" },
  ]);
  await session.close();
});

test("the host is asked again with its fingerprint; when it has forgotten this device, the card is posted again", async () => {
  const r = await device();
  const { near } = await app(r.ctx, ["local"]);
  const { session, peers } = await open(near);
  r.host.answer({ here: true, v: "7", peers: [], msgs: [] });
  await until(() => r.host.polls.length >= 2);
  expect(r.host.polls[1]?.get("d")).toBe("7");
  expect(peers).toEqual([[]]);
  r.host.answer({ here: false });
  await until(() => r.host.polls.length >= 3);
  expect(r.log).toEqual(["card", "start", "card"]);
  expect(r.host.posts[1]?.card).toEqual(r.host.posts[0]?.card);
  expect(r.host.polls[2]?.get("d")).toBe("");
  await session.close();
});

test("the host tells what changed: only new cards are checked, gone ones leave, a list that starts over replaces what was", async () => {
  const r = await device();
  const { near } = await app(r.ctx, ["local"]);
  const { session, peers } = await open(near);
  const verify = vi.spyOn(r.ctx.store, "verify");
  const bobCard = await cardOf(bob, BOB, take(ep("bb"), "Bob"));
  const carolCard = await cardOf(carol, CAROL, take(ep("cc"), "Carol"));
  r.host.answer({
    here: true,
    v: "e.2",
    full: true,
    add: [
      { card: bobCard, how: "net" },
      { card: carolCard, how: "net" },
    ],
    gone: [],
    msgs: [],
  });
  await until(() => peers.length >= 1);
  expect(peers[0]?.map((p) => p.endpoint)).toEqual([ep("bb"), ep("cc")]);
  const checked = verify.mock.calls.length;
  // Carol leaves; nothing else changed, and no card is checked again.
  r.host.answer({ here: true, v: "e.3", add: [], gone: [ep("cc")], msgs: [] });
  await until(() => peers.length >= 2);
  expect(r.host.polls[1]?.get("d")).toBe("e.2");
  expect(peers[1]?.map((p) => p.endpoint)).toEqual([ep("bb")]);
  expect(verify.mock.calls.length).toBe(checked);
  // Bob's next card does not check: he is not listed on the old one either.
  r.host.answer({ here: true, v: "e.4", add: [{ card: await cardOf(alice, BOB, take(ep("bb"), "Bob")), how: "net" }], gone: [], msgs: [] });
  await until(() => peers.length >= 3);
  expect(peers[2]).toEqual([]);
  // A list that starts over (the host restarted) replaces what was listed.
  r.host.answer({ here: true, v: "f.1", full: true, add: [{ card: carolCard, how: "geo" }], gone: [], msgs: [] });
  await until(() => peers.length >= 4);
  expect(peers[3]?.map((p) => [p.endpoint, p.how])).toEqual([[ep("cc"), "geo"]]);
  expect(r.host.polls[4]?.get("d")).toBe("f.1");
  await session.close();
});

test("a card about to go stale is signed again and posted before the next poll", async () => {
  const r = await device();
  const { near } = await app(r.ctx, ["local"]);
  const { session } = await open(near);
  const first = header(r.host.posts[0]?.card);
  const later = Date.now() + 6 * 60_000;
  vi.spyOn(Date, "now").mockReturnValue(later);
  r.host.answer({ here: true, v: "1", peers: [], msgs: [] });
  await until(() => r.host.posts.length >= 2);
  const renewed = header(r.host.posts[1]?.card);
  expect(Number(renewed.at)).toBe(later);
  expect(Number(renewed.at)).toBeGreaterThan(Number(first.at));
  expect(renewed.key).toBe(ME);
  await session.close();
});

test("place posts the card again with the code and the cell; the same place twice posts once; a bad one is refused", async () => {
  const r = await device();
  const { near } = await app(r.ctx, ["local"]);
  const { session } = await open(near);
  await session.place({ code: "1234", cell: "w4rqnzb" });
  expect(r.host.posts[1]).toMatchObject({ code: "1234", cell: "w4rqnzb", card: r.host.posts[0]?.card });
  await session.place({ code: "1234", cell: "w4rqnzb" });
  expect(r.host.posts).toHaveLength(2);
  await session.place({ code: "", cell: "" });
  expect(r.host.posts[2]).toMatchObject({ code: "", cell: "" });
  await expect(session.place({ code: "12a4" })).rejects.toMatchObject({ word: "bad" });
  await expect(session.place({ code: "1234", cell: "w4rq" })).rejects.toMatchObject({ word: "bad" });
  await session.close();
});

/** A WebRTC stand-in. `opens`: the data channel opens a moment after the offer is made; otherwise it never does. */
function rtc(opens: boolean): void {
  class Peer {
    onicecandidate: unknown = null;
    ondatachannel: unknown = null;
    onconnectionstatechange: unknown = null;
    connectionState = "new";
    currentRemoteDescription = null;
    localDescription: { toJSON(): unknown } | null = null;
    private channel: { readyState: string; onopen: (() => void) | null } | undefined;
    createDataChannel(): unknown {
      this.channel = { readyState: "connecting", onopen: null };
      return Object.assign(this.channel, { bufferedAmount: 0, binaryType: "", send() {}, onmessage: null, onclose: null });
    }
    async createOffer(): Promise<unknown> {
      return { type: "offer", sdp: "v=0" };
    }
    async setLocalDescription(d: unknown): Promise<void> {
      this.localDescription = { toJSON: () => d };
      const channel = this.channel;
      if (opens && channel) {
        setTimeout(() => {
          channel.readyState = "open";
          channel.onopen?.();
        }, 5);
      }
    }
    close(): void {}
  }
  vi.stubGlobal("RTCPeerConnection", Peer);
}

test("a send waits for a direct channel, then goes by the relay; the offer goes through the host's mailbox", async () => {
  rtc(false);
  const r = await device({ config: { directMs: 60 } });
  const { near } = await app(r.ctx, ["local"]);
  const { session, peers } = await open(near);
  r.host.answer({ here: true, v: "1", msgs: [], peers: [{ card: await cardOf(bob, BOB, take(ep("bb"), "Bob")), how: "net" }] });
  await until(() => peers.length > 0);
  const states: unknown[][] = [];
  const started = Date.now();
  const via = await session.send(ep("bb"), utf8("你好"), (...state) => states.push(state));
  expect(via).toBe("relay");
  expect(Date.now() - started).toBeGreaterThanOrEqual(50);
  expect(r.nodes[0]?.sent).toEqual([{ to: ep("bb"), direct: false, data: utf8("你好") }]);
  expect(states).toEqual([
    ["connecting", undefined, undefined],
    ["sending", 0, "relay"],
    ["done", 1, "relay"],
  ]);
  await until(() => r.host.says.length > 0);
  expect(r.host.says[0]).toEqual({ to: ep("bb"), msg: { from: ME, offer: { type: "offer", sdp: "v=0" } } });
  // Only to a device listed now.
  await expect(session.send(ep("ee"), utf8("hi"))).rejects.toBeInstanceOf(NearError);
  await session.close();
});

test("when the direct channel opens in time, the send goes direct", async () => {
  rtc(true);
  const r = await device();
  const { near } = await app(r.ctx, ["local"]);
  const { session, peers } = await open(near);
  r.host.answer({ here: true, v: "1", msgs: [], peers: [{ card: await cardOf(bob, BOB, take(ep("bb"), "Bob")), how: "net" }] });
  await until(() => peers.length > 0);
  expect(await session.send(ep("bb"), "hi")).toBe("direct");
  expect(r.nodes[0]?.sent[0]).toMatchObject({ to: ep("bb"), direct: true });
  await session.close();
});

test("what comes in is handed on only from a listed device", async () => {
  const r = await device();
  const { near } = await app(r.ctx, ["local"]);
  const { session, peers, got } = await open(near);
  r.host.answer({ here: true, v: "1", msgs: [], peers: [{ card: await cardOf(bob, BOB, take(ep("bb"), "Bob")), how: "net" }] });
  await until(() => peers.length > 0);
  const node = r.nodes[0] as FakeNode;
  node.push(ep("ee"), utf8("from nobody"));
  node.push(ep("bb"), utf8("from Bob"), "direct");
  await until(() => got.length > 0);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(got).toEqual([{ who: BOB, name: "Bob", endpoint: ep("bb"), data: utf8("from Bob"), via: "direct" }]);
  await session.close();
});

test("no app opens 同网 without a grant for the topic, and the facade offers apps only open", async () => {
  const r = await device();
  const none = await app(r.ctx);
  await expect(none.near.open("take", { topic: "local" })).rejects.toMatchObject({ name: "NearError", word: "deny" });
  const other = await app(r.ctx, ["log"]);
  await expect(other.near.open("take", { topic: "local" })).rejects.toMatchObject({ word: "deny" });
  const granted = await app(r.ctx, ["local"]);
  await expect(granted.near.open("send" as never, { topic: "local" })).rejects.toMatchObject({ word: "bad" });
  // Refused before anything is loaded, signed or posted.
  expect(r.loads()).toBe(0);
  expect(r.host.posts).toEqual([]);
  expect(() => (granted.near as unknown as { peerOf: unknown }).peerOf).toThrow("does not offer peerOf");
});

test("with no identity here, opening asks the person for one first (store/no-identity), then fails with auth; nothing starts", async () => {
  const r = await device({ nobody: true });
  const asked: string[] = [];
  r.ctx.on("store/no-identity", async (what) => void asked.push(what));
  const { near } = await app(r.ctx, ["local"]);
  await expect(near.open("give", { topic: "local" })).rejects.toMatchObject({ name: "NearError", word: "auth" });
  expect(asked).toEqual(["near/give"]);
  expect(r.loads()).toBe(0);
  expect(r.host.posts).toEqual([]);
});

test("offline, opening fails at once with the link's word, and no endpoint starts", async () => {
  const r = await device({ offline: true });
  const { near } = await app(r.ctx, ["local"]);
  await expect(near.open("take", { topic: "local" })).rejects.toMatchObject({ word: "offline" });
  expect(r.log).toEqual([]);
  expect(r.nodes).toEqual([]);
});

test("a card the host refuses fails the open, and no endpoint starts", async () => {
  const r = await device();
  r.host.refuse = true;
  const { near } = await app(r.ctx, ["local"]);
  await expect(near.open("take", { topic: "local" })).rejects.toMatchObject({ status: 400 });
  expect(r.log).toEqual(["card"]);
});

test("a network with as many devices as may see one another fails the open as crowded; the link stays up", async () => {
  const r = await device();
  r.host.crowded = true;
  const { near } = await app(r.ctx, ["local"]);
  await expect(near.open("take", { topic: "local" })).rejects.toMatchObject({ word: "crowded", name: "NearError" });
  expect(r.log).toEqual(["card"]);
  expect(r.ctx.link.state).toBe("up");
});

test("a session ends with the app that opened it, and every session ends with the service", async () => {
  const r = await device();
  const first = await app(r.ctx, ["local"]);
  await open(first.near);
  await first.fiber.dispose();
  await until(() => r.log.includes("bye"));
  expect(r.nodes[0]?.closed).toBe(true);

  const second = await app(r.ctx, ["local"]);
  await open(second.near);
  await open(second.near);
  await r.near.dispose();
  await until(() => r.log.filter((x) => x === "bye").length === 3);
  expect(r.nodes.map((n) => n.closed)).toEqual([true, true, true]);
});

test("the page going away says bye by beacon at once, so the others do not list this device twice when it comes back", async () => {
  const target = new EventTarget();
  const beacons: { url: string; body: string }[] = [];
  const g = globalThis as unknown as Record<string, unknown>;
  const had = { add: g.addEventListener, remove: g.removeEventListener, navigator: g.navigator };
  g.addEventListener = target.addEventListener.bind(target);
  g.removeEventListener = target.removeEventListener.bind(target);
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      sendBeacon: (url: string, data: Blob) => {
        void data.text().then((body) => beacons.push({ url, body }));
        return true;
      },
    },
  });
  try {
    const r = await device();
    const { near } = await app(r.ctx, ["local"]);
    const { session } = await open(near);
    target.dispatchEvent(new Event("pagehide"));
    await until(() => beacons.length > 0);
    expect(beacons).toEqual([{ url: "http://host.test/.well-known/pol-near", body: JSON.stringify({ bye: ME }) }]);
    // Once the session is closed, the page going away sends nothing more.
    await session.close();
    target.dispatchEvent(new Event("pagehide"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(beacons).toHaveLength(1);
  } finally {
    g.addEventListener = had.add;
    g.removeEventListener = had.remove;
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: had.navigator });
  }
});
