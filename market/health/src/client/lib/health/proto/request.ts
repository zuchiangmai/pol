import type { TimedInit } from "../../limits.ts";
import type { HealthOs } from "../os.ts";

type Rec = { jws: string };

export type Code =
  | "bad"
  | "auth"
  | "unknown"
  | "busy"
  | "gone"
  | "clock"
  | "slow"
  | "upstream"
  | "not_ready"
  | "network"
  | "server"
  | "denied";
const SERVER_CODES: ReadonlySet<string> = new Set(["bad", "auth", "unknown", "busy", "gone", "clock", "slow", "upstream", "not_ready"]);

export type Failure = { ok: false; code: Code; status?: number; signed?: Rec };
export type Result<T = Record<string, unknown>> = { ok: true; body: T } | Failure;

export interface Net {
  fetch(input: RequestInfo | URL, init?: TimedInit): Promise<Response>;
  base: string;
  aud: string;
}

export interface PostOptions {
  reregister: () => Promise<{ ok: true } | Failure>;
  retryOn?: readonly Code[];
  signed?: Rec;
}

export async function send<T = Record<string, unknown>>(
  os: Pick<HealthOs, "detach">,
  net: Net,
  path: string,
  type: string,
  body: Record<string, unknown>,
  signed?: Rec,
): Promise<Result<T>> {
  let rec = signed;
  if (!rec) {
    try {
      rec = await os.detach(type, { aud: net.aud, ...body });
    } catch {
      return { ok: false, code: "denied" };
    }
  }
  let res: Response;
  try {
    res = await net.fetch(`${net.base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(rec),
    });
  } catch {
    return { ok: false, code: "network", signed: rec };
  }
  return readReply<T>(res, rec);
}

export async function readReply<T>(res: Response, signed?: Rec): Promise<Result<T>> {
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return { ok: false, code: "server", status: res.status, ...(signed ? { signed } : {}) };
  }
  const err = (json as { err?: unknown } | null)?.err;
  if (typeof err === "string" && SERVER_CODES.has(err)) return { ok: false, code: err as Code, status: res.status };
  if (res.ok && json && typeof json === "object" && !Array.isArray(json)) return { ok: true, body: json as T };
  return { ok: false, code: "server", status: res.status, ...(signed ? { signed } : {}) };
}

export async function post<T = Record<string, unknown>>(
  os: Pick<HealthOs, "detach">,
  net: Net,
  path: string,
  type: string,
  body: Record<string, unknown>,
  opts: PostOptions,
): Promise<Result<T>> {
  const first = await send<T>(os, net, path, type, body, opts.signed);
  if (first.ok || !(opts.retryOn ?? ["auth"]).includes(first.code)) return first;
  const again = await opts.reregister();
  if (!again.ok) return { ok: false, code: again.code, ...(again.status !== undefined ? { status: again.status } : {}) };
  return send<T>(os, net, path, type, body);
}
