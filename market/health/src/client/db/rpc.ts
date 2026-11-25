/* 主线程和 db.worker 之间的请求/回应协议。纯函数，不碰 Worker：worker 和测试都经它。
   主线程 → worker：{ init: { uid, hexkey } } 一次，之后是 { id, op, args }，最后 { close: true }；
   worker → 主线程：{ evt: "ready" | "fail" }、关好以后 { evt: "closed" }、长操作的 { evt: "progress", op, done, total }，和对每个请求的 { id, ok, value | code }。
   错误经 postMessage 会丢掉类（HealthDbError 变成普通对象），所以回应里只带 code 字符串。 */

export interface Wire {
  id: number;
  op: string;
  args?: unknown;
}

export type Reply = { id: number; ok: true; value: unknown } | { id: number; ok: false; code: string; detail?: string };

/** fail 的 code：busy 另一个标签页已打开；nostore 没有 OPFS；open 开库失败（钥匙不对、文件坏了） */
export type FailCode = "busy" | "nostore" | "open" | "damaged";
export type WorkerEvent =
  | { evt: "ready" }
  /** After { close }: the queued requests are done, the database and its files closed and the lock let go */
  | { evt: "closed" }
  | { evt: "fail"; code: FailCode; detail?: string }
  | { evt: "progress"; op: string; done: number; total: number };

export type InitMsg = { init: { uid: string; hexkey: string } };
export type CloseMsg = { close: true };

export const isReply = (m: unknown): m is Reply => !!m && typeof m === "object" && "id" in m && "ok" in m;
export const isEvent = (m: unknown): m is WorkerEvent => !!m && typeof m === "object" && "evt" in m;
export const isWire = (m: unknown): m is Wire => !!m && typeof m === "object" && "id" in m && "op" in m && !("ok" in m);

/** 把任何错误变成 code：有 code 字符串的（HealthDbError、RpcError）原样，别的是 internal */
export function errorCode(e: unknown): { code: string; detail?: string } {
  const code = (e as { code?: unknown } | null)?.code;
  const detail = e instanceof Error ? e.message : String(e);
  return { code: typeof code === "string" && /^[a-z_]{1,32}$/.test(code) ? code : "internal", detail };
}

export type HandlerMap = Record<string, (args: any) => unknown>;

/** worker 端：照 op 找处理函数，把结果或错误包成回应。同步和异步的处理函数都行 */
export async function dispatch(handlers: HandlerMap, msg: Wire): Promise<Reply> {
  const fn = Object.hasOwn(handlers, msg.op) ? handlers[msg.op] : undefined;
  if (!fn) return { id: msg.id, ok: false, code: "no_op" };
  try {
    return { id: msg.id, ok: true, value: await fn(msg.args) };
  } catch (e) {
    return { id: msg.id, ok: false, ...errorCode(e) };
  }
}

/** 值里的二进制（Uint8Array 的 buffer）转移而不是复制：导出的库可能很大。只看第一层和第二层 */
export function transfersOf(v: unknown): ArrayBuffer[] {
  const out: ArrayBuffer[] = [];
  const see = (x: unknown) => {
    if (x instanceof Uint8Array && x.buffer instanceof ArrayBuffer && !out.includes(x.buffer)) out.push(x.buffer);
  };
  see(v);
  if (v && typeof v === "object") for (const x of Object.values(v)) see(x);
  return out;
}

export class RpcError extends Error {
  code: string;
  constructor(code: string, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
    this.name = "RpcError";
  }
}

export interface Caller {
  call<T = unknown>(op: string, args?: unknown, transfer?: Transferable[]): Promise<T>;
  /** 收到 worker 的回应时调 */
  onReply(r: Reply): void;
  /** worker 没了（终止、崩溃）：所有还没回的请求都以这个 code 失败 */
  failAll(code: string): void;
  pending(): number;
}

/** 主线程端：给每个请求一个 id，回应来了按 id 找回 Promise */
export function createCaller(post: (m: Wire, transfer?: Transferable[]) => void): Caller {
  let next = 1;
  const waiting = new Map<number, { ok: (v: unknown) => void; no: (e: RpcError) => void }>();
  return {
    call<T>(op: string, args?: unknown, transfer: Transferable[] = []) {
      const id = next++;
      return new Promise<T>((ok, no) => {
        waiting.set(id, { ok: ok as (v: unknown) => void, no });
        try {
          post({ id, op, args }, transfer);
        } catch (e) {
          waiting.delete(id);
          no(e instanceof RpcError ? e : new RpcError("post", String(e)));
        }
      });
    },
    onReply(r) {
      const w = waiting.get(r.id);
      if (!w) return;
      waiting.delete(r.id);
      if (r.ok) w.ok(r.value);
      else w.no(new RpcError(r.code, r.detail));
    },
    failAll(code) {
      for (const [id, w] of [...waiting]) {
        waiting.delete(id);
        w.no(new RpcError(code));
      }
    },
    pending: () => waiting.size,
  };
}

/** 按处理函数的签名生成带类型的客户端：client.latest() 等于 call("latest") */
export type Client<H extends Record<string, (a: any) => any>> = {
  [K in keyof H]: Parameters<H[K]> extends []
    ? () => Promise<Awaited<ReturnType<H[K]>>>
    : (a: Parameters<H[K]>[0]) => Promise<Awaited<ReturnType<H[K]>>>;
};

/** 参数里的二进制是转移过去的，调用方之后不能再用 */
export function clientOf<H extends Record<string, (a: any) => any>>(caller: Pick<Caller, "call">): Client<H> {
  return new Proxy({} as Client<H>, {
    get: (_, op) => (typeof op === "string" ? (args?: unknown) => caller.call(op, args, transfersOf(args)) : undefined),
  });
}
