import { type PinnedAnswer, type PublicLookupFn, requestPinned, resolvePublicAddress } from "@pol/public-net";

const MAX_REDIRECTS = 5;
const MAX_BYTES = 131_072;
const TIMEOUT_MS = 25_000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const HOP_HEADERS = new Set([
  "accept-encoding",
  "connection",
  "content-length",
  "expect",
  "host",
  "keep-alive",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

export interface HttpFetchRequest {
  readonly url: string;
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

export interface HttpFetchAnswer {
  readonly status: number;
  readonly url: string;
  readonly text: string;
}

export interface HttpFetchNet {
  readonly lookup?: PublicLookupFn;
  readonly request?: typeof requestPinned;
}

function httpsUrl(text: string, base?: URL): URL {
  let url: URL;
  try {
    url = new URL(text, base);
  } catch {
    throw new Error("Invalid URL.");
  }
  if (url.protocol !== "https:") throw new Error("Only https:// endpoints are permitted.");
  if (url.username || url.password) throw new Error("Put credentials in secretEnvName, not in the URL.");
  return url;
}

function requestHeaders(headers: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    const lower = name.toLowerCase();
    if (!HOP_HEADERS.has(lower) && !lower.startsWith("proxy-")) out[lower] = value;
  }
  return { "user-agent": "srv-demos/1.0", ...out, "accept-encoding": "identity" };
}

/**
 * Requests an https URL a Bot wrote. Every hop goes only to a checked public address. A redirect is followed for GET
 * and HEAD alone, and leaving the origin drops the caller's headers, which may carry a key.
 */
export async function httpFetch(input: HttpFetchRequest, net: HttpFetchNet = {}): Promise<HttpFetchAnswer> {
  const send = net.request ?? requestPinned;
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const method = (input.method ?? "GET").toUpperCase();
  const follows = method === "GET" || method === "HEAD";
  let url = httpsUrl(input.url);
  let headers = requestHeaders(input.headers);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const address = await resolvePublicAddress(url.hostname, net.lookup);
    signal.throwIfAborted();
    const answer: PinnedAnswer = await send(url, address, {
      method,
      headers,
      ...(input.body !== undefined ? { body: input.body } : {}),
      maxBytes: MAX_BYTES,
      timeoutMs: TIMEOUT_MS,
      signal,
    });
    if (!follows || !REDIRECTS.has(answer.status) || answer.location === undefined) {
      const text = new TextDecoder().decode(answer.bytes);
      const moved = answer.location !== undefined && REDIRECTS.has(answer.status) ? `Redirects to ${answer.location}\n` : "";
      return { status: answer.status, url: url.toString(), text: `${moved}${text}` };
    }
    const next = httpsUrl(answer.location, url);
    if (next.origin !== url.origin) headers = requestHeaders(undefined);
    url = next;
  }
  throw new Error("Too many redirects.");
}
