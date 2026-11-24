/* 签名请求（协议 0.1）：os.detach 签 → fetch POST → 收到 auth 时重新登记一次再试。
   不放界面文字：只返回代码，由应用翻成话。本文件不判断时间：at 由 os.detach 取设备时刻，时钟差由后端判（clock），
   所以没有 now 参数。 */
/* What is signed is a request of health's own account, `{ jws }` (lib/account.ts, protocol 0.1), sent as it is */
/** Signs a detached compact JWS request to the health backend. */
export interface RequestSigner {
  detach(type: string, body?: Record<string, unknown>): Promise<{ jws: string }>;
}

type Rec = { jws: string };

/** 后端的错误码（协议 0）加上本地才有的三种：network（没连上）、server（回应不是协议里的形状）、denied（os.detach 拒了） */
export type Code = "bad" | "auth" | "unknown" | "busy" | "gone" | "clock" | "slow" | "upstream" | "network" | "server" | "denied";
const SERVER_CODES: ReadonlySet<string> = new Set(["bad", "auth", "unknown", "busy", "gone", "clock", "slow", "upstream"]);

export type Failure = { ok: false; code: Code; status?: number; signed?: Rec };
export type Result<T = Record<string, unknown>> = { ok: true; body: T } | Failure;

export interface Net {
  fetch: typeof fetch;
  /** 后端地址，不带末尾斜线 */
  base: string;
  /** 后端自己的域名，签进 body.aud（协议 0.1 第 1 步） */
  aud: string;
}

export interface PostOptions {
  /** 重新登记签名钥匙（keys.ts 的 registerKey）。成功才重试 */
  reregister: () => Promise<{ ok: true } | Failure>;
  /** 收到这些码就重新登记并重试一次；默认只有 auth */
  retryOn?: readonly Code[];
  /** 上次网络错误时返回的 signed：原样重发，不重签（后端按指纹 5 分钟内回第一次的回应，协议 0.1 第 4 步） */
  signed?: Rec;
}

/** 签一次、发一次，不重试。登记钥匙自己用它（登记失败不能再触发登记）。 */
export async function send<T = Record<string, unknown>>(
  os: RequestSigner,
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

/** 读后端的回应：`{err}` 是协议的错误码，`ok` 且是对象就是成功，别的都是 server。 */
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
  os: RequestSigner,
  net: Net,
  path: string,
  type: string,
  body: Record<string, unknown>,
  opts: PostOptions,
): Promise<Result<T>> {
  const first = await send<T>(os, net, path, type, body, opts.signed);
  if (first.ok || !(opts.retryOn ?? ["auth"]).includes(first.code)) return first;
  const again = await opts.reregister();
  /* 重新登记失败：只回错误码，不带重新登记那条 health/key 的签名，免得调用方把它当成本请求的重试件再发（数据流分析 2026-11-16） */
  if (!again.ok) return { ok: false, code: again.code, ...(again.status !== undefined ? { status: again.status } : {}) };
  return send<T>(os, net, path, type, body);
}
