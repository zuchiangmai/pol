interface From {
  tab: string;
  seq: number;
  at: number;
}

export interface Wire {
  id: number;
  op: string;
  args?: unknown;
  from?: From;
}

export type Reply = { id: number; ok: true; value: unknown } | { id: number; ok: false; code: string; detail?: string };

export type FailCode = "busy" | "nostore" | "open" | "damaged";
export type WorkerEvent =
  | { evt: "loaded" }
  | { evt: "long" }
  | { evt: "ready"; ms?: Record<string, number> }
  | { evt: "checked"; ms: number }
  | { evt: "closed"; kept?: boolean }
  | { evt: "fail"; code: FailCode; detail?: string }
  | { evt: "progress"; op: string; done: number; total: number };

export type InitMsg = { init: { uid: string; hexkey: string; check?: boolean } };

export const isReply = (m: unknown): m is Reply => !!m && typeof m === "object" && "id" in m && "ok" in m;
export const isEvent = (m: unknown): m is WorkerEvent => !!m && typeof m === "object" && "evt" in m;
export const isWire = (m: unknown): m is Wire => !!m && typeof m === "object" && "id" in m && "op" in m && !("ok" in m);

export function errorCode(e: unknown): { code: string; detail?: string } {
  const code = (e as { code?: unknown } | null)?.code;
  const detail = e instanceof Error ? e.message : String(e);
  return { code: typeof code === "string" && /^[a-z_]{1,32}$/.test(code) ? code : "internal", detail };
}

export type HandlerMap = Record<string, (args: any) => unknown>;

export async function dispatch(handlers: HandlerMap, msg: Wire): Promise<Reply> {
  const fn = Object.hasOwn(handlers, msg.op) ? handlers[msg.op] : undefined;
  if (!fn) return { id: msg.id, ok: false, code: "no_op" };
  try {
    return { id: msg.id, ok: true, value: await fn(msg.args) };
  } catch (e) {
    return { id: msg.id, ok: false, ...errorCode(e) };
  }
}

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

interface Caller {
  call<T = unknown>(op: string, args?: unknown, transfer?: Transferable[]): Promise<T>;
  onReply(r: Reply): void;
  failAll(code: string): void;
  pending(): number;
}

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

export type Client<H extends Record<string, (a: any) => any>> = {
  [K in keyof H]: Parameters<H[K]> extends []
    ? () => Promise<Awaited<ReturnType<H[K]>>>
    : (a: Parameters<H[K]>[0]) => Promise<Awaited<ReturnType<H[K]>>>;
};

export function clientOf<H extends Record<string, (a: any) => any>>(caller: Pick<Caller, "call">): Client<H> {
  return new Proxy({} as Client<H>, {
    get: (_, op) => (typeof op === "string" ? (args?: unknown) => caller.call(op, args, transfersOf(args)) : undefined),
  });
}
