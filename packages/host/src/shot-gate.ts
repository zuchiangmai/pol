// The gate a shot's browser reaches the network through: an HTTP proxy on
// 127.0.0.1 that takes plain requests (absolute-form GET and the like) and
// CONNECT tunnels, and passes on only those to the public internet. It is
// where the decision is made: the browser is started with this proxy as its
// only way out (shot-chrome.ts), so the page, every redirect, subresource,
// frame, fetch, worker and WebSocket asks here, one request at a time.
//
// Each request: port 80 or 443 only; the host name resolved here, every
// address it resolves to must be public (isPublicAddress, link.ts), and the
// connection goes to the address that was checked, so a second DNS answer
// cannot point elsewhere (DNS rebinding). An IP literal is checked as it is.
// A refused request gets no answer: its connection is closed, so a refused
// page fails to load instead of showing this gate's words. The bytes passed
// through, both ways, are counted against one limit for the whole shot.
//
// Sources: OWASP Server-Side Request Forgery Prevention Cheat Sheet
// (https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html:
// allow-list the scheme and port, resolve and validate every address, do not
// follow redirects unchecked, guard against DNS rebinding); RFC 9110 §9.3.6
// (CONNECT) and §7.6.1 (hop-by-hop fields, Connection).

import { lookup } from "node:dns/promises";
import { createServer, type IncomingMessage, request, type ServerResponse } from "node:http";
import { isIP, connect as netConnect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { isPublicAddress } from "./plugins/link.ts";

export interface Address {
  address: string;
  family: number;
}

export interface GateOptions {
  /** The most bytes passed through for one shot, both ways together. */
  maxBytes: number;
  /** Resolves a host name to all its addresses; the system's resolver by default. */
  resolve?: (host: string) => Promise<Address[]>;
  /** Opens a TCP connection to an address that was checked; net.connect by default. */
  connect?: (address: string, port: number) => Socket;
  /** Told the host of each request refused, as it is refused. */
  onRefused?: (host: string) => void;
}

export interface Gate {
  /** Where the proxy listens, as `127.0.0.1:<port>`. */
  readonly proxy: string;
  /** The hosts of the requests refused, in order. */
  readonly refused: readonly string[];
  /** The bytes passed through so far. */
  readonly used: number;
  /** Whether the shot passed more than `maxBytes`, after which everything was cut. */
  readonly over: boolean;
  close(): Promise<void>;
}

export class GateRefusal extends Error {
  override name = "GateRefusal";
  /** blocked: not on the public internet, or another port; unreachable: the name does not resolve. */
  readonly word: "blocked" | "unreachable";
  constructor(word: "blocked" | "unreachable", text: string) {
    super(text);
    this.word = word;
  }
}

const PORTS: ReadonlySet<number> = new Set([80, 443]);

const systemResolve = async (host: string): Promise<Address[]> => lookup(host, { all: true, verbatim: true });

/** The address to connect to for a host and port: only 80 and 443, and every address the name resolves to public. */
export async function checkedAddress(host: string, port: number, resolve: (host: string) => Promise<Address[]> = systemResolve) {
  if (!PORTS.has(port)) throw new GateRefusal("blocked", `only the ports 80 and 443, not ${port}`);
  const bare = host.replace(/^\[|\]$/g, "");
  if (bare === "") throw new GateRefusal("blocked", "no host");
  if (isIP(bare)) {
    if (!isPublicAddress(bare)) throw new GateRefusal("blocked", `${bare} is not on the public internet`);
    return { address: bare, family: isIP(bare) };
  }
  let found: Address[];
  try {
    found = await resolve(bare);
  } catch {
    throw new GateRefusal("unreachable", `${bare} does not resolve`);
  }
  const first = found[0];
  if (!first) throw new GateRefusal("unreachable", `${bare} does not resolve`);
  if (found.some((a) => !isPublicAddress(a.address)))
    throw new GateRefusal("blocked", `${bare} resolves to an address not on the public internet`);
  return first;
}

/** Fields of one hop only (RFC 9110 §7.6.1), and the browser's words to this proxy: not passed on. */
const HOP = new Set([
  "connection",
  "proxy-connection",
  "keep-alive",
  "proxy-authorization",
  "proxy-authenticate",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function passable(headers: IncomingMessage["headers"]): Record<string, string | string[]> {
  const named = new Set(
    String(headers.connection ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined || HOP.has(k) || named.has(k)) continue;
    out[k] = v;
  }
  return out;
}

/** `host:port` of a CONNECT request, IPv6 in brackets. */
function authority(text: string): { host: string; port: number } | undefined {
  const m = /^(\[[0-9a-fA-F:.]+\]|[^:/\s]+):(\d{1,5})$/.exec(text);
  if (!m?.[1] || !m[2]) return undefined;
  return { host: m[1], port: Number(m[2]) };
}

/** Opens a gate on 127.0.0.1 with a port of its own. */
export async function openGate(opts: GateOptions): Promise<Gate> {
  const resolve = opts.resolve ?? systemResolve;
  const connect = opts.connect ?? ((address: string, port: number) => netConnect({ host: address, port }));
  const refused: string[] = [];
  const open = new Set<Duplex>();
  let used = 0;
  let over = false;

  const track = (s: Duplex) => {
    open.add(s);
    s.once("close", () => open.delete(s));
    return s;
  };
  const cutAll = () => {
    for (const s of open) s.destroy();
  };
  const count = (n: number) => {
    used += n;
    if (used > opts.maxBytes && !over) {
      over = true;
      cutAll();
    }
  };
  const refuse = (host: string, socket: Duplex) => {
    refused.push(host);
    opts.onRefused?.(host);
    socket.destroy();
  };

  const onRequest = async (req: IncomingMessage, res: ServerResponse) => {
    let url: URL;
    try {
      url = new URL(req.url ?? "");
    } catch {
      refuse(String(req.url ?? ""), req.socket);
      return;
    }
    if (url.protocol !== "http:" || over) {
      refuse(url.host, req.socket);
      return;
    }
    let address: Address;
    try {
      address = await checkedAddress(url.hostname, Number(url.port || 80), resolve);
    } catch {
      refuse(url.hostname, req.socket);
      return;
    }
    const upstream = request(
      {
        method: req.method,
        path: `${url.pathname}${url.search}`,
        headers: { ...passable(req.headers), host: url.host },
        // The address that was checked, and no other.
        createConnection: () => track(connect(address.address, Number(url.port || 80))),
        setHost: false,
      },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, passable(answer.headers));
        answer.on("data", (chunk: Buffer) => count(chunk.length));
        answer.pipe(res);
      },
    );
    upstream.on("error", () => req.socket.destroy());
    req.on("data", (chunk: Buffer) => count(chunk.length));
    req.pipe(upstream);
  };

  const onConnect = async (req: IncomingMessage, client: Duplex, head: Buffer) => {
    track(client);
    client.on("error", () => client.destroy());
    const target = authority(req.url ?? "");
    if (!target || over) {
      refuse(String(req.url ?? ""), client);
      return;
    }
    let address: Address;
    try {
      address = await checkedAddress(target.host, target.port, resolve);
    } catch {
      refuse(target.host.replace(/^\[|\]$/g, ""), client);
      return;
    }
    const upstream = track(connect(address.address, target.port));
    upstream.on("error", () => {
      upstream.destroy();
      client.destroy();
    });
    upstream.once("connect", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) {
        count(head.length);
        upstream.write(head);
      }
      upstream.on("data", (chunk: Buffer) => count(chunk.length));
      client.on("data", (chunk: Buffer) => count(chunk.length));
      upstream.pipe(client);
      client.pipe(upstream);
    });
    client.once("close", () => upstream.destroy());
    upstream.once("close", () => client.destroy());
  };

  const server = createServer((req, res) => void onRequest(req, res));
  server.on("connection", (s: Socket) => track(s));
  server.on("connect", (req, socket, head) => void onConnect(req, socket, head));
  // A WebSocket over plain HTTP asks to upgrade the proxy's own connection: refused.
  server.on("upgrade", (req: IncomingMessage, socket: Duplex) => refuse(String(req.headers.host ?? ""), socket));
  server.on("clientError", (_err, socket) => socket.destroy());

  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => done());
  });
  const where = server.address();
  if (where === null || typeof where !== "object") throw new Error("the gate has no port");

  return {
    proxy: `127.0.0.1:${where.port}`,
    refused,
    get used() {
      return used;
    },
    get over() {
      return over;
    },
    close: () =>
      new Promise<void>((done) => {
        cutAll();
        server.close(() => done());
      }),
  };
}
