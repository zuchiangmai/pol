// The login relay (specs/login.md "The Relay") and the pointer to the login
// page (login.md "Finding the Login Page"). Rooms live in memory only: one
// sealed message each, at most 64 KiB, forgotten 5 minutes after the first request.
//
// Nobody signs in to use the relay, so it guards itself. The rooms are kept in
// the order they were opened: forgetting looks only at the oldest. When the
// host holds as many rooms as it may, an empty room makes way first (the
// receiving page's next ask opens it again, and a message posted meanwhile
// opens it too), then a room whose message was read already; a message
// nobody has read yet is never pushed out. A client (an address, behind a
// proxy the one the proxy names) may have only so many unread messages
// waiting, and all the messages together only so many bytes.

import { isRoom } from "@pol/zu";
import { CORS, type Endpoint, type HandlerOptions, problem, readLimited } from "./respond.ts";

const ROOM_MS = 5 * 60_000;
const MAX_MESSAGE = 64 * 1024;

export interface RelayLimits {
  /** Most rooms held at once. */
  readonly maxRooms: number;
  /** Most bytes of messages held at once, all rooms together. */
  readonly maxBytes: number;
  /** Most messages one client may have waiting that nobody has read yet. */
  readonly perClient: number;
}

export const RELAY_LIMITS: RelayLimits = { maxRooms: 10_000, maxBytes: 32 * 1024 * 1024, perClient: 64 };

interface Room {
  readonly opened: number;
  message?: Uint8Array;
  /** Who posted the message. */
  client?: string;
  read: boolean;
}

export type PutResult = "put" | "taken" | "full" | "yours";

export class Relay {
  /** In the order they were opened. */
  private readonly rooms = new Map<string, Room>();
  /** The rooms with no message yet, in the order they were opened. */
  private readonly empty = new Set<string>();
  /** The rooms whose message was read, in the order they were read. */
  private readonly read = new Set<string>();
  /** Unread messages by who posted them. */
  private readonly unread = new Map<string, number>();
  private held = 0;
  private readonly now: () => number;
  readonly limits: RelayLimits;

  constructor(options: { now?: () => number } & Partial<RelayLimits> = {}) {
    this.now = options.now ?? Date.now;
    this.limits = {
      maxRooms: options.maxRooms ?? RELAY_LIMITS.maxRooms,
      maxBytes: options.maxBytes ?? RELAY_LIMITS.maxBytes,
      perClient: options.perClient ?? RELAY_LIMITS.perClient,
    };
  }

  /** The rooms held now. */
  get size(): number {
    return this.rooms.size;
  }

  /** The bytes of the messages held now. */
  get bytes(): number {
    return this.held;
  }

  /** Posts the room's one message: "taken" when it has one already; "full" when the host holds too much; "yours" when this client has too many unread. */
  put(id: string, message: Uint8Array, client = ""): PutResult {
    this.sweep();
    const had = this.rooms.get(id);
    if (had?.message) return "taken";
    if ((this.unread.get(client) ?? 0) >= this.limits.perClient) return "yours";
    while (this.held + message.length > this.limits.maxBytes) {
      const first = this.read.values().next();
      if (first.done) return "full";
      this.forget(first.value);
    }
    const r = had ?? this.open(id);
    if (!r) return "full";
    r.message = message;
    r.client = client;
    this.empty.delete(id);
    this.held += message.length;
    this.unread.set(client, (this.unread.get(client) ?? 0) + 1);
    return "put";
  }

  /** The room's message, once it is there. Asking opens the room ("A room comes into being with the first request for it"). */
  get(id: string): Uint8Array | undefined {
    this.sweep();
    const r = this.rooms.get(id) ?? this.open(id);
    if (!r?.message) return undefined;
    if (!r.read) {
      r.read = true;
      this.read.add(id);
      this.unwait(r);
    }
    return r.message;
  }

  /** Forgets the rooms opened 5 minutes ago or more; they are the first in order. */
  private sweep(): void {
    const t = this.now();
    for (const [id, r] of this.rooms) {
      if (t - r.opened < ROOM_MS) break;
      this.forget(id);
    }
  }

  /** A new room, making way when the host holds as many as it may; undefined when none can make way. */
  private open(id: string): Room | undefined {
    if (this.rooms.size >= this.limits.maxRooms) {
      const first = this.empty.values().next();
      const way = first.done ? this.read.values().next() : first;
      if (way.done) return undefined;
      this.forget(way.value);
    }
    const r: Room = { opened: this.now(), read: false };
    this.rooms.set(id, r);
    this.empty.add(id);
    return r;
  }

  private forget(id: string): void {
    const r = this.rooms.get(id);
    if (!r) return;
    this.rooms.delete(id);
    this.empty.delete(id);
    this.read.delete(id);
    if (r.message) {
      this.held -= r.message.length;
      if (!r.read) this.unwait(r);
    }
  }

  private unwait(r: Room): void {
    const client = r.client ?? "";
    const n = (this.unread.get(client) ?? 1) - 1;
    if (n > 0) this.unread.set(client, n);
    else this.unread.delete(client);
  }
}

// --------------------------------------------------------------- clients

/** An IPv4 address as its 4 bytes, or undefined. */
function v4(text: string): number[] | undefined {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!m) return undefined;
  const bytes = m.slice(1).map(Number);
  return bytes.every((b) => b <= 255) ? bytes : undefined;
}

/** An IPv6 address as its 8 groups, or undefined; an embedded IPv4 tail is read as 2 groups. */
function v6(text: string): number[] | undefined {
  if (!text.includes(":")) return undefined;
  let s = text;
  const tail: number[] = [];
  const dot = s.lastIndexOf(":");
  const four = v4(s.slice(dot + 1));
  if (four) {
    tail.push(((four[0] as number) << 8) | (four[1] as number), ((four[2] as number) << 8) | (four[3] as number));
    s = s.slice(0, dot + 1);
    if (!s.endsWith("::")) s = s.slice(0, -1);
  }
  const halves = s.split("::");
  if (halves.length > 2) return undefined;
  const groups = (part: string): number[] | undefined =>
    part === ""
      ? []
      : part.split(":").every((g) => /^[0-9a-fA-F]{1,4}$/.test(g))
        ? part.split(":").map((g) => Number.parseInt(g, 16))
        : undefined;
  const left = groups(halves[0] as string);
  const right = halves.length === 2 ? groups(halves[1] as string) : [];
  if (!left || !right) return undefined;
  const fill = 8 - left.length - right.length - tail.length;
  if (halves.length === 1 ? fill !== 0 : fill < 1) return undefined;
  return [...left, ...new Array<number>(fill).fill(0), ...right, ...tail];
}

/** Loopback, private, link-local or shared (carrier NAT): an address of this machine, its network or a proxy's. */
function isInside(bytes: readonly number[]): boolean {
  const [a = 0, b = 0] = bytes;
  return (
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b < 32) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b < 128)
  );
}

/** What an address counts as: an IPv4 address by itself, an IPv6 one by its /64; "inside" for one within; undefined when unreadable. */
function clientKey(text: string): string | undefined {
  const bare = (text.split("%")[0] as string).trim();
  const four = v4(bare);
  if (four) return isInside(four) ? "inside" : four.join(".");
  const groups = v6(bare);
  if (!groups) return undefined;
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    const [hi = 0, lo = 0] = [groups[6], groups[7]];
    return clientKey(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`);
  }
  const first = groups[0] as number;
  if (groups.slice(0, 7).every((g) => g === 0) || (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80) return "inside";
  return groups
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(":");
}

/**
 * Who a request comes from, for the relay's limits: the direct peer's address, or, when that is a proxy on this
 * machine or its network, the last address the proxies named in X-Forwarded-For that is not one of theirs. Entries
 * further left are the client's own to write, and are not read.
 */
export function clientOf(direct: string, forwarded: string | null): string {
  const peer = clientKey(direct);
  if (peer !== "inside" || !forwarded) return peer ?? "";
  const hops = forwarded.split(",");
  for (let i = hops.length - 1; i >= 0; i--) {
    const key = clientKey(hops[i] as string);
    if (key === undefined) return "";
    if (key !== "inside") return key;
  }
  return "inside";
}

// ------------------------------------------------------------- endpoints

/**
 * A person opened the room's address in a browser: a phone's own camera opens a QR code that way. The room has
 * nothing for a person to see, so they are sent to the page that reads the code (apps/web /link); the code's key
 * is after the #, which the browser keeps across the redirect and never sends here. The pages' own requests are
 * fetches (Sec-Fetch-Mode cors), and an older browser without Sec-Fetch headers is known by asking for a page.
 */
function openedInBrowser(req: Request): boolean {
  const mode = req.headers.get("sec-fetch-mode");
  return mode === null ? /\btext\/html\b/.test(req.headers.get("accept") ?? "") : mode === "navigate";
}

function noStoreProblem(status: number, message: string): Response {
  return new Response(`${message}\n`, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...CORS },
  });
}

/** zu-relay/<room>, for a request from `direct` (the address that connected to the host). */
export async function answerRelay(req: Request, rest: string, r: Relay | undefined, direct = ""): Promise<Response> {
  if (!r || !isRoom(rest)) return noStoreProblem(404, "no such room");
  if (req.method === "GET" && openedInBrowser(req)) {
    return new Response(null, { status: 302, headers: { location: `/link?room=${rest}`, "cache-control": "no-store" } });
  }
  if (req.method === "POST") {
    const bytes = await readLimited(req, MAX_MESSAGE);
    const result = r.put(rest, bytes, clientOf(direct, req.headers.get("x-forwarded-for")));
    if (result === "taken") return problem(409, "this room has its message");
    if (result === "full") return problem(503, "too many rooms; try again later");
    if (result === "yours") return problem(503, "too many of your messages are waiting to be read; try again later");
    return new Response(null, { status: 204, headers: CORS });
  }
  const message = r.get(rest);
  if (!message) return noStoreProblem(404, "nothing yet");
  return new Response(message.slice(), {
    status: 200,
    headers: { "content-type": "application/octet-stream", "cache-control": "no-store", ...CORS },
  });
}

/** zu-relay/ as an endpoint of createHandler, which does not say who connected: every request is one client. */
export const relay: Endpoint<Pick<HandlerOptions, "relay">> = {
  path: "zu-relay/",
  methods: ["GET", "POST"],
  handle: (req, rest, opts) => answerRelay(req, rest, opts.relay),
};

export const zuLogin: Endpoint<Pick<HandlerOptions, "loginPage">> = {
  path: "zu-login",
  methods: ["GET"],
  async handle(_req, _rest, opts) {
    if (!opts.loginPage) return problem(404, "this host names no login page");
    return new Response(opts.loginPage, { status: 200, headers: { "content-type": "text/plain", ...CORS } });
  },
};
