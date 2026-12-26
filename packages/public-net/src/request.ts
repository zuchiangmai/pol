import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { isPublicAddress } from "./address.ts";

const BLOCKED_NAMES = [".localhost", ".local", ".internal"] as const;

/** One IP address of a host name. */
export interface ResolvedPublicAddress {
  readonly address: string;
  readonly family: number;
}

/** Returns every address of a host name. */
export type PublicLookupFn = (hostname: string) => Promise<readonly ResolvedPublicAddress[]>;

/** Why a public address check refused a host. */
export type PublicNetReason = "blocked" | "unresolved";

/** A host the public address check refused. */
export class PublicNetError extends Error {
  readonly reason: PublicNetReason;

  constructor(reason: PublicNetReason) {
    super(reason === "blocked" ? "the host is not on the public internet" : "the host name does not resolve");
    this.name = "PublicNetError";
    this.reason = reason;
  }
}

function defaultLookup(hostname: string): Promise<readonly ResolvedPublicAddress[]> {
  return dnsLookup(hostname, { all: true });
}

/**
 * The address to connect to for `host`, a host name or an IP address. Throws `PublicNetError` when the name does not
 * resolve or any of its addresses is not on the public internet.
 */
export async function resolvePublicAddress(host: string, lookupFn: PublicLookupFn = defaultLookup): Promise<ResolvedPublicAddress> {
  const bare = host.replace(/^\[|\]$/g, "");
  const family = isIP(bare);
  if (family) {
    if (!isPublicAddress(bare)) throw new PublicNetError("blocked");
    return { address: bare, family };
  }
  const name = bare.toLowerCase().replace(/\.$/, "");
  if (name === "localhost" || BLOCKED_NAMES.some((suffix) => name.endsWith(suffix))) throw new PublicNetError("blocked");
  let found: readonly ResolvedPublicAddress[];
  try {
    found = await lookupFn(bare);
  } catch {
    throw new PublicNetError("unresolved");
  }
  const first = found[0];
  if (!first || found.some((a) => !isPublicAddress(a.address))) throw new PublicNetError("blocked");
  return first;
}

/** One request to a checked address. */
export interface PinnedRequestOptions {
  readonly method?: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly maxBytes: number;
  /** How long the connection may stay silent. */
  readonly timeoutMs: number;
  /** Ends the request at a total deadline. */
  readonly signal?: AbortSignal;
  /** Whether to read the body of an answer with this status; every body by default. */
  readonly readBody?: (status: number) => boolean;
}

/** One answer, its redirect not followed. */
export interface PinnedAnswer {
  readonly status: number;
  readonly location?: string;
  readonly type: string;
  readonly bytes: Uint8Array;
}

/** Sends one request over a connection to `address`, whatever the host name resolves to by then. Follows no redirect. */
export function requestPinned(url: URL, address: ResolvedPublicAddress, opts: PinnedRequestOptions): Promise<PinnedAnswer> {
  return new Promise<PinnedAnswer>((resolve, reject) => {
    const request = url.protocol === "https:" ? httpsRequest : httpRequest;
    const fixedLookup: LookupFunction = (_host, options, done) => {
      if (options.all) done(null, [{ address: address.address, family: address.family }]);
      else done(null, address.address, address.family);
    };
    const req = request(
      url,
      {
        method: opts.method ?? "GET",
        headers: { ...opts.headers },
        lookup: fixedLookup,
        timeout: opts.timeoutMs,
        ...(opts.signal ? { signal: opts.signal } : {}),
      },
      (res: IncomingMessage) => {
        const status = res.statusCode ?? 0;
        const location = res.headers.location;
        const head = { status, type: String(res.headers["content-type"] ?? ""), ...(location ? { location } : {}) };
        if (opts.readBody && !opts.readBody(status)) {
          res.resume();
          resolve({ ...head, bytes: new Uint8Array() });
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        let settled = false;
        res.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
          size += chunk.length;
          if (size >= opts.maxBytes) res.destroy();
        });
        const done = () => {
          if (settled) return;
          settled = true;
          if (opts.signal?.aborted) reject(new Error("the answer took too long"));
          else resolve({ ...head, bytes: new Uint8Array(Buffer.concat(chunks).subarray(0, opts.maxBytes)) });
        };
        res.on("end", done);
        res.on("close", done);
        res.on("error", done);
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end(opts.body);
  });
}
