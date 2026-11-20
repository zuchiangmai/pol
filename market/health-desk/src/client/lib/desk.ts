/* 服务台对后端 desk 接口的封装（协议 4，V0.2 的 desk.ts）：每个 op 一个函数，每个请求都是以服务人员身份签名的信封
   （模型的 sign，协议 0.1），经 POST /h/1/desk 发出。后端不存签名钥匙，每次问目录，所以不用先登记。
   不放界面文字：只返回代码，由页面翻成话。回应形状不对一律按 server 处理，界面不用再判。 */
import type { Envelope } from "@pol/app-kit/envelope";

export interface Session {
  session: string;
  /** 设备场次有 device，房间场次有 room */
  device?: string;
  room?: string;
  uid: string;
  from: number;
  until: number;
  /** 房间没有短码 */
  code?: string;
}
export interface BoardLine {
  id: string;
  name: string;
  /** 佔着它的场次，空闲时没有 */
  open?: Session;
  /** 是否开放自助 */
  self?: boolean;
}
export interface Pending {
  id: string;
  device: string;
  at: number;
  hint: string;
}
export interface Board {
  devices: BoardLine[];
  rooms: BoardLine[];
  pending: Pending[];
}
export interface Who {
  uid: string;
  history: { device: string; day: string }[];
  open: Session[];
}
/** 管理员和授权使用者，都是 DID */
export interface Staff {
  admins: string[];
  staff: string[];
}

/** 后端的错误码（协议 0）加上本地的：network（没连上）、server（回应不是协议里的形状）、denied（签不了名）、toobig（密文太大） */
export type Code =
  | "bad"
  | "auth"
  | "unknown"
  | "busy"
  | "gone"
  | "clock"
  | "slow"
  | "upstream"
  | "network"
  | "server"
  | "denied"
  | "toobig";
const SERVER_CODES: ReadonlySet<string> = new Set(["bad", "auth", "unknown", "busy", "gone", "clock", "slow", "upstream"]);

/** signed：网络出错时这份签好的请求，原样重发（后端按指纹 5 分钟内回第一次的回应） */
export type Result<T> = { ok: true; body: T } | { ok: false; code: Code; status?: number; signed?: Envelope };

export interface Net {
  fetch: typeof fetch;
  /** 后端地址，不带末尾斜线 */
  base: string;
  /** 后端自己的域名，签进 body.aud */
  aud: string;
}

/** 签一份信封：模型的 sign */
export type Sign = (type: string, body: Record<string, unknown>) => Promise<Envelope>;

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const str = (x: unknown): x is string => typeof x === "string";
const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const strs = (x: unknown): x is string[] => Array.isArray(x) && x.every(str);

function session(x: unknown): Session | null {
  if (!isObj(x) || !str(x.session) || !str(x.uid) || !num(x.from) || !num(x.until)) return null;
  if (!(str(x.device) || str(x.room)) || (x.code !== undefined && !str(x.code))) return null;
  return {
    session: x.session,
    uid: x.uid,
    from: x.from,
    until: x.until,
    ...(str(x.device) ? { device: x.device } : {}),
    ...(str(x.room) ? { room: x.room } : {}),
    ...(str(x.code) ? { code: x.code } : {}),
  };
}
function line(x: unknown): BoardLine | null {
  if (!isObj(x) || !str(x.id) || !str(x.name)) return null;
  const open = x.open === undefined ? undefined : session(x.open);
  if (open === null) return null;
  return { id: x.id, name: x.name, ...(open ? { open } : {}), ...(typeof x.self === "boolean" ? { self: x.self } : {}) };
}
const each = <T>(x: unknown, one: (v: unknown) => T | null): T[] | null => {
  if (!Array.isArray(x)) return null;
  const out: T[] = [];
  for (const v of x) {
    const p = one(v);
    if (p === null) return null;
    out.push(p);
  }
  return out;
};

export function parseBoard(x: unknown): Board | null {
  if (!isObj(x)) return null;
  const devices = each(x.devices, line);
  const rooms = each(x.rooms, line);
  const pending = each(x.pending, (p): Pending | null =>
    isObj(p) && str(p.id) && str(p.device) && num(p.at) && str(p.hint) ? { id: p.id, device: p.device, at: p.at, hint: p.hint } : null,
  );
  return devices && rooms && pending ? { devices, rooms, pending } : null;
}
export function parseWho(x: unknown): Who | null {
  if (!isObj(x) || !str(x.uid)) return null;
  const history = each(x.history, (h) => (isObj(h) && str(h.device) && str(h.day) ? { device: h.device, day: h.day } : null));
  const open = each(x.open, session);
  return history && open ? { uid: x.uid, history, open } : null;
}
export function parseStaff(x: unknown): Staff | null {
  return isObj(x) && strs(x.admins) && strs(x.staff) ? { admins: x.admins, staff: x.staff } : null;
}
const empty = (x: unknown): Record<string, never> | null => (isObj(x) && !Object.keys(x).length ? {} : null);

export interface Retry {
  /** 上次网络错误时返回的 signed：原样重发，不重签 */
  signed?: Envelope;
}

export interface Desk {
  who(qr: string, o?: Retry): Promise<Result<Who>>;
  board(): Promise<Result<Board>>;
  start(qr: string, target: { device: string } | { room: string; until: number }, o?: Retry): Promise<Result<Session>>;
  stop(session: string, o?: Retry): Promise<Result<Record<string, never>>>;
  /** `ct`：b64url(enc ‖ 密文)，在这个浏览器里封好的 */
  submit(a: { qr: string; device: string; id: string; ct: string }, o?: Retry): Promise<Result<Record<string, never>>>;
  claim(pending: string, qr: string, o?: Retry): Promise<Result<Record<string, never>>>;
  reissue(qr: string, o?: Retry): Promise<Result<Record<string, never>>>;
  /** 列名单；没有权限（不是服务人员）是 auth */
  staff(): Promise<Result<Staff>>;
  /** 加对方：交他此刻出示的身份码，后端验过（签名、目录里的钥匙、90 秒内）按它的签名人加（协议 4.6） */
  staffAddPass(pass: string, o?: Retry): Promise<Result<Staff>>;
  staffRemove(did: string, o?: Retry): Promise<Result<Staff>>;
}

/** 签一次、发一次（协议 0.1）；网络错误时带回签好的那份，原样重发用 */
async function send(sign: Sign, net: Net, body: Record<string, unknown>, signed?: Envelope): Promise<Result<unknown>> {
  let env = signed;
  if (!env) {
    try {
      env = await sign("health/desk", { aud: net.aud, ...body });
    } catch {
      return { ok: false, code: "denied" };
    }
  }
  let res: Response;
  try {
    res = await net.fetch(`${net.base}/h/1/desk`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(env),
    });
  } catch {
    return { ok: false, code: "network", signed: env };
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return { ok: false, code: "server", status: res.status };
  }
  const err = (json as { err?: unknown } | null)?.err;
  if (typeof err === "string" && SERVER_CODES.has(err)) return { ok: false, code: err as Code, status: res.status };
  if (res.ok && isObj(json)) return { ok: true, body: json };
  return { ok: false, code: "server", status: res.status };
}

export function createDesk(sign: Sign, net: Net): Desk {
  const op = async <T>(parse: (x: unknown) => T | null, body: Record<string, unknown>, o?: Retry): Promise<Result<T>> => {
    const r = await send(sign, net, body, o?.signed);
    if (!r.ok) return r;
    const v = parse(r.body);
    return v === null ? { ok: false, code: "server" } : { ok: true, body: v };
  };
  return {
    who: (qr, o) => op(parseWho, { op: "who", qr }, o),
    board: () => op(parseBoard, { op: "board" }),
    start: (qr, target, o) => op(session, { op: "start", qr, ...target }, o),
    stop: (s, o) => op(empty, { op: "stop", session: s }, o),
    submit: (a, o) => op(empty, { op: "submit", ...a }, o),
    claim: (pending, qr, o) => op(empty, { op: "claim", pending, qr }, o),
    reissue: (qr, o) => op(empty, { op: "reissue", qr }, o),
    staff: () => op(parseStaff, { op: "staff" }),
    staffAddPass: (pass, o) => op(parseStaff, { op: "staff", pass }, o),
    staffRemove: (did, o) => op(parseStaff, { op: "staff", remove: did }, o),
  };
}
