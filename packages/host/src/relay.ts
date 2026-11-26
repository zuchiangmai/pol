// The login relay (specs/login.md "The Relay") and the pointer to the login
// page (login.md "Finding the Login Page"). Rooms live in memory only: one
// sealed message each, at most 64 KiB, forgotten 5 minutes after the first request.

import { isRoom } from "@pol/zu";
import { CORS, type Endpoint, type HandlerOptions, problem, readLimited } from "./respond.ts";

const ROOM_MS = 5 * 60_000;
const MAX_MESSAGE = 64 * 1024;

interface Room {
  opened: number;
  message?: Uint8Array;
}

export class Relay {
  private readonly rooms = new Map<string, Room>();
  private readonly now: () => number;
  readonly maxRooms: number;

  constructor(options: { now?: () => number; maxRooms?: number } = {}) {
    this.now = options.now ?? Date.now;
    this.maxRooms = options.maxRooms ?? 10_000;
  }

  private room(id: string): Room | undefined {
    const t = this.now();
    for (const [k, r] of this.rooms) if (t - r.opened >= ROOM_MS) this.rooms.delete(k);
    let r = this.rooms.get(id);
    if (!r) {
      if (this.rooms.size >= this.maxRooms) return undefined;
      r = { opened: t };
      this.rooms.set(id, r); // "A room comes into being with the first request for it"
    }
    return r;
  }

  /** "put", "taken" when the room has its message already, "full" when the host holds too many rooms. */
  put(id: string, message: Uint8Array): "put" | "taken" | "full" {
    const r = this.room(id);
    if (!r) return "full";
    if (r.message) return "taken";
    r.message = message;
    return "put";
  }

  get(id: string): Uint8Array | undefined {
    return this.room(id)?.message;
  }
}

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

export const relay: Endpoint<Pick<HandlerOptions, "relay">> = {
  path: "zu-relay/",
  methods: ["GET", "POST"],
  async handle(req, rest, opts) {
    const r = opts.relay;
    if (!r || !isRoom(rest)) return noStoreProblem(404, "no such room");
    if (req.method === "GET" && openedInBrowser(req)) {
      return new Response(null, { status: 302, headers: { location: `/link?room=${rest}`, "cache-control": "no-store" } });
    }
    if (req.method === "POST") {
      const bytes = await readLimited(req, MAX_MESSAGE);
      const result = r.put(rest, bytes);
      if (result === "taken") return problem(409, "this room has its message");
      if (result === "full") return problem(503, "too many rooms; try again later");
      return new Response(null, { status: 204, headers: CORS });
    }
    const message = r.get(rest);
    if (!message) return noStoreProblem(404, "nothing yet");
    return new Response(message.slice(), {
      status: 200,
      headers: { "content-type": "application/octet-stream", "cache-control": "no-store", ...CORS },
    });
  },
};

export const zuLogin: Endpoint<Pick<HandlerOptions, "loginPage">> = {
  path: "zu-login",
  methods: ["GET"],
  async handle(_req, _rest, opts) {
    if (!opts.loginPage) return problem(404, "this host names no login page");
    return new Response(opts.loginPage, { status: 200, headers: { "content-type": "text/plain", ...CORS } });
  },
};
