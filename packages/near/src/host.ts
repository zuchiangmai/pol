// near: same-network transfer (在地传输), the host's half (ARCHITECTURE.md
// "Kernel and default plugins"). Devices near each other find each other here, pass
// each other the few words that open a WebRTC data channel, and pass through
// the iroh relay on this machine, which asks here whether to let an endpoint
// in. What a device sends to another never passes through the host: it goes
// over iroh, end to end encrypted, directly or through the relay.
// The room, the networks and the cards are in ../near.ts. All JSON:
//
//   POST /.well-known/pol-near           { card, code?, cell? } → { ok, net }   hold a card
//                                        { bye: <endpoint> } → { ok }           leave
//   GET  /.well-known/pol-near?me=&d=    → { here, v, full?, add: [{ card, how }], gone: [<endpoint>], more?, msgs }
//                                        a long poll for what changed since the `v` named (room.ts "room")
//   GET  /.well-known/pol-near?me=&v=    → { here, v, peers: [{ card, how }], msgs }   the whole list, as pages
//                                        built before `d` ask
//   POST /.well-known/pol-near/<to>      { from, offer? | answer? | ice? } → { ok }   a word for `to`
//   POST /.well-known/pol-near/_access   for iroh-relay's [access.http]: "true" or "false"
//
// A bad request is 400, too many endpoints or too much mail 503, too many
// devices on one network with one code 429 (err "crowded": the host is not in
// trouble, so the device's link is not told it is), a word to someone the
// sender does not see 404; each with { err, detail }.

import { field, fields } from "@pol/boot/config";
import { CORS, type Peer, problem, readLimited, TooLarge } from "@pol/boot/http";
import type {} from "@pol/host";
import type { Route } from "@pol/host/http";
import type { Context } from "cordis";
import { CardCheck, CardError, CELL, isEndpoint, isLoopback, NEAR_PAGE, NearRoom, netOf } from "./room.ts";

export const name = "near";
export const inject = ["http", "did", "cities"];

const PATH = "pol-near";
const CODE = /^\d{4}$/;
const MAIL_FIELDS = ["from", "offer", "answer", "ice"];

export interface Config {
  /** An endpoint not asked about for this long is gone, in milliseconds. */
  readonly ttlMs: number;
  /** How long a list waits for a change before it answers anyway, in milliseconds. */
  readonly waitMs: number;
  /** Most endpoints held at once; beyond, a new card is answered 503. */
  readonly maxEndpoints: number;
  /** Most words waiting for one endpoint; the oldest go first. */
  readonly mailPerEndpoint: number;
  /** Most bytes of words waiting for all endpoints together; beyond, a word is answered 503. */
  readonly maxMailTotalBytes: number;
  /** The largest card post, in bytes: a card and a code and a cell. */
  readonly maxPostBytes: number;
  /** The largest word, in bytes. */
  readonly maxMailBytes: number;
  /** Most devices with one topic and code on one network, who all see one another; beyond, a new card is answered 503. */
  readonly maxPerNet: number;
  /** Most devices one answer of changes carries; the rest follow at once. */
  readonly pagePeers: number;
  /** Most bytes of cards one answer of changes carries (a card at least). */
  readonly maxAnswerBytes: number;
}

// V0.2's NEAR_TTL, NEAR_MAX, NEAR_MSGS, NEAR_BYTES and NEAR_POST, and its 25-second wait.
export const Config = fields<Config>({
  ttlMs: field.integer(1, 3_600_000, 30_000),
  waitMs: field.integer(1, 120_000, 25_000),
  maxEndpoints: field.integer(1, 1_000_000, 5000),
  mailPerEndpoint: field.integer(1, 10_000, 64),
  maxMailTotalBytes: field.integer(1024, 1_000_000_000, 32 * 1024 * 1024),
  maxPostBytes: field.integer(1024, 1024 * 1024, 40 * 1024),
  maxMailBytes: field.integer(1024, 1024 * 1024, 16 * 1024),
  maxPerNet: field.integer(2, 1_000_000, NEAR_PAGE.maxPerNet),
  pagePeers: field.integer(1, 10_000, NEAR_PAGE.pagePeers),
  maxAnswerBytes: field.integer(1024, 64 * 1024 * 1024, NEAR_PAGE.maxAnswerBytes),
});

export interface NearDeps {
  readonly config: Config;
  readonly room: NearRoom;
  readonly cards: CardCheck;
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...CORS },
  });
}

function refuse(status: number, err: string, detail: string): Response {
  return json({ err, detail }, status);
}

/** The JSON object a request carries; undefined when it carries none within `max` bytes. */
async function readObject(req: Request, max: number): Promise<{ value: Record<string, unknown>; size: number } | undefined> {
  let bytes: Uint8Array;
  try {
    bytes = await readLimited(req, max);
  } catch (err) {
    if (err instanceof TooLarge) return undefined;
    throw err;
  }
  try {
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? { value: value as Record<string, unknown>, size: bytes.length }
      : undefined;
  } catch {
    return undefined;
  }
}

/** The network a request came from (../near.ts `netOf`). */
function netOfRequest(req: Request, peer: Peer): string | undefined {
  return netOf(peer.address, req.headers.get("x-forwarded-for") ?? "");
}

/** `code` and `cell` as a card post gives them; empty when left out. */
function codeAndCell(post: Record<string, unknown>): { code: string; cell: string } | undefined {
  const code = post.code ?? "";
  const cell = post.cell ?? "";
  if (typeof code !== "string" || (code !== "" && !CODE.test(code))) return undefined;
  if (typeof cell !== "string" || (cell !== "" && !CELL.test(cell))) return undefined;
  return { code, cell };
}

async function hold(req: Request, peer: Peer, deps: NearDeps): Promise<Response> {
  const read = await readObject(req, deps.config.maxPostBytes);
  if (!read) return refuse(400, "bad", `not a JSON object of at most ${deps.config.maxPostBytes} bytes`);
  const post = read.value;
  if ("bye" in post) {
    if (!isEndpoint(post.bye)) return refuse(400, "bad", "bye is an endpoint: 64 lowercase hex digits");
    deps.room.bye(post.bye);
    return json({ ok: true });
  }
  const net = netOfRequest(req, peer);
  if (net === undefined) return refuse(400, "bad", "the address this request came from cannot be read");
  const where = codeAndCell(post);
  if (!where) return refuse(400, "bad", "code is empty or 4 digits; cell is empty or a 7-character geohash");
  // Before the work of verifying: a full room says so at once.
  const claimed = (post.card as { body?: { endpoint?: unknown } } | undefined)?.body?.endpoint;
  deps.room.sweep();
  if (deps.room.size >= deps.config.maxEndpoints && !(isEndpoint(claimed) && deps.room.has(claimed))) {
    return refuse(503, "busy", "too many devices in the room now");
  }
  let checked: Awaited<ReturnType<CardCheck["check"]>>;
  try {
    checked = await deps.cards.check(post.card);
  } catch (err) {
    if (!(err instanceof CardError)) throw err;
    return err.word === "busy" ? refuse(503, "busy", err.message) : refuse(400, "bad", err.message);
  }
  const held = deps.room.hold(checked.card, checked.id, net, where.code, where.cell);
  if (held === "full") return refuse(503, "busy", "too many devices in the room now");
  if (held === "crowded") return refuse(429, "crowded", "too many devices on this network see one another; agree on a code");
  return json({ ok: true, net: net.slice(0, 6) });
}

async function list(req: Request, peer: Peer, deps: NearDeps): Promise<Response> {
  const params = new URL(req.url).searchParams;
  const me = params.get("me") ?? "";
  if (!isEndpoint(me)) return refuse(400, "bad", "me is an endpoint: 64 lowercase hex digits");
  const net = netOfRequest(req, peer);
  if (net === undefined) return refuse(400, "bad", "the address this request came from cannot be read");
  const changes = params.get("d");
  const answer =
    changes === null
      ? await deps.room.list(me, params.get("v") ?? "", net, req.signal)
      : await deps.room.changes(me, changes, net, req.signal);
  // Nobody is there to read it.
  if (!answer) return new Response(null, { status: 204, headers: CORS });
  return json(answer);
}

async function send(req: Request, to: string, deps: NearDeps): Promise<Response> {
  const read = await readObject(req, deps.config.maxMailBytes);
  if (!read) return refuse(400, "bad", `not a JSON object of at most ${deps.config.maxMailBytes} bytes`);
  const msg = read.value;
  if (!isEndpoint(msg.from)) return refuse(400, "bad", "from is an endpoint: 64 lowercase hex digits");
  if (!Object.keys(msg).every((k) => MAIL_FIELDS.includes(k)) || !("offer" in msg || "answer" in msg || "ice" in msg)) {
    return refuse(400, "bad", "a word is { from, offer | answer | ice }");
  }
  const sent = deps.room.send(to, msg, read.size);
  if (sent === "none") return refuse(404, "none", "these two devices do not see each other");
  if (sent === "full") return refuse(503, "busy", "too many words waiting in the room now");
  return json({ ok: true });
}

/**
 * iroh-relay asks, for each endpoint that connects, whether to let it in
 * ([access.http]): only an endpoint held now. Only the relay on this machine
 * asks, straight at the host's port: a request through a proxy carries
 * X-Forwarded-For, and is answered 404 like anything from elsewhere.
 */
async function access(req: Request, peer: Peer, deps: NearDeps): Promise<Response> {
  if (!isLoopback(peer.address) || req.headers.get("x-forwarded-for")) return problem(404, "not found");
  // iroh-relay 1.x documents X-Iroh-Endpoint-Id and sends X-Iroh-NodeId: both are read.
  const endpoint = (req.headers.get("x-iroh-nodeid") || req.headers.get("x-iroh-endpoint-id") || "").toLowerCase();
  try {
    await readLimited(req, deps.config.maxMailBytes);
  } catch (err) {
    if (!(err instanceof TooLarge)) throw err;
  }
  const yes = isEndpoint(endpoint) && deps.room.has(endpoint);
  return new Response(yes ? "true" : "false", {
    status: 200,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

/** The two routes, for ctx.http. */
export function nearRoutes(deps: NearDeps): Route[] {
  return [
    {
      path: PATH,
      methods: ["GET", "POST"],
      handle: (req, _rest, peer) => (req.method === "GET" ? list(req, peer, deps) : hold(req, peer, deps)),
    },
    {
      path: `${PATH}/`,
      methods: ["POST"],
      async handle(req, rest, peer) {
        if (rest === "_access") return access(req, peer, deps);
        if (isEndpoint(rest)) return send(req, rest, deps);
        return problem(404, "not found");
      },
    },
  ];
}

export function apply(ctx: Context, config: Config): void {
  const city = (() => {
    const c = ctx.cities.city();
    if (c === undefined) throw new Error(`${name}: this host operates no city (the cities row has no keyFile)`);
    return c;
  })();
  const room = new NearRoom(config);
  const cards = new CardCheck({ city, keys: ctx.did.resolver, dev: ctx.did.dev, maxRemembered: config.maxEndpoints * 2 });
  ctx.effect(() => {
    // Gone devices leave the lists of those still waiting, without waiting for someone to ask.
    const timer = setInterval(() => room.sweep(), Math.max(10, Math.floor(config.ttlMs / 3)));
    timer.unref();
    return () => {
      clearInterval(timer);
      room.close();
    };
  }, "near room");
  for (const route of nearRoutes({ config, room, cards })) ctx.http.mount(route);
}
