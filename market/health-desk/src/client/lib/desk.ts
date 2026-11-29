import type { Signed } from "../../model.ts";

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
  /** pol: the device's kind (forcedecks …); older backends don't send it */
  kind?: string;
  /** pol: a ForceDecks device as its Windows side last said (ForceDecks system document v1.0 §8.2) */
  fd?: FdLine;
}
/** pol: a ForceDecks device on the board: its state, what its screen shows, and who holds it */
export interface FdLine {
  state: "available" | "in_use" | "unavailable";
  /** Why, in the Windows side's words (idle, recording_view, dialog …); for staff only */
  detail: string | null;
  /** Since when it's been so; null when the backend never heard from it */
  since: number | null;
  lease?: { label: string; state: "opening" | "open" | "closed" | "failed"; since: number };
}
interface Pending {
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
/** 名单上的一个人：服务台账户号，和管理员加他时填的名字（管理员来自后端配置，名字可能是空的） */
export interface Person {
  id: string;
  name: string;
}
/** 管理员和授权使用者 */
export interface Staff {
  admins: Person[];
  staff: Person[];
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
export type Result<T> = { ok: true; body: T } | { ok: false; code: Code; status?: number; signed?: Signed };

export interface Net {
  fetch: typeof fetch;
  /** 后端地址，不带末尾斜线 */
  base: string;
  /** 后端自己的域名，签进 body.aud */
  aud: string;
}

type Sign = (typ: string, body: Record<string, unknown>) => Promise<Signed>;

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const str = (x: unknown): x is string => typeof x === "string";
const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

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
const FD_STATES = ["available", "in_use", "unavailable"] as const;
const LEASE_STATES = ["opening", "open", "closed", "failed"] as const;
function fdLine(x: unknown): FdLine | null {
  if (!isObj(x) || !(num(x.since) || x.since === null)) return null;
  const state = FD_STATES.find((s) => s === x.state);
  if (!state) return null;
  const l = x.lease;
  const lstate = isObj(l) ? LEASE_STATES.find((s) => s === l.state) : undefined;
  const lease = isObj(l) && lstate && str(l.label) && num(l.since) ? { label: l.label, state: lstate, since: l.since } : undefined;
  return { state, detail: str(x.detail) ? x.detail : null, since: num(x.since) ? x.since : null, ...(lease ? { lease } : {}) };
}
function line(x: unknown): BoardLine | null {
  if (!isObj(x) || !str(x.id) || !str(x.name)) return null;
  const open = x.open === undefined ? undefined : session(x.open);
  if (open === null) return null;
  const fd = x.fd === undefined ? null : fdLine(x.fd);
  return {
    id: x.id,
    name: x.name,
    ...(open ? { open } : {}),
    ...(typeof x.self === "boolean" ? { self: x.self } : {}),
    ...(str(x.kind) ? { kind: x.kind } : {}),
    ...(fd ? { fd } : {}),
  };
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
function parseWho(x: unknown): Who | null {
  if (!isObj(x) || !str(x.uid)) return null;
  const history = each(x.history, (h) => (isObj(h) && str(h.device) && str(h.day) ? { device: h.device, day: h.day } : null));
  const open = each(x.open, session);
  return history && open ? { uid: x.uid, history, open } : null;
}
const person = (x: unknown): Person | null =>
  isObj(x) && str(x.id) && /^[0-9a-f]{64}$/.test(x.id) && str(x.name) ? { id: x.id, name: x.name } : null;
function parseStaff(x: unknown): Staff | null {
  if (!isObj(x)) return null;
  const admins = each(x.admins, person);
  const staff = each(x.staff, person);
  return admins && staff ? { admins, staff } : null;
}
const attOf = (x: unknown): { att: string } | null => (isObj(x) && str(x.att) ? { att: x.att } : null);
const empty = (x: unknown): Record<string, never> | null => (isObj(x) && !Object.keys(x).length ? {} : null);

export interface Retry {
  /** 上次网络错误时返回的 signed：原样重发，不重签 */
  signed?: Signed;
}

interface Desk {
  who(qr: string, o?: Retry): Promise<Result<Who>>;
  board(): Promise<Result<Board>>;
  start(qr: string, target: { device: string } | { room: string; until: number }, o?: Retry): Promise<Result<Session>>;
  stop(session: string, o?: Retry): Promise<Result<Record<string, never>>>;
  submit(a: { qr: string; device: string; id: string; ct: string }, o?: Retry): Promise<Result<Record<string, never>>>;
  claim(pending: string, qr: string, o?: Retry): Promise<Result<Record<string, never>>>;
  attest(h: string): Promise<Result<{ att: string }>>;
  staff(): Promise<Result<Staff>>;
  staffAddPass(pass: string, name: string, o?: Retry): Promise<Result<Staff>>;
  staffRemove(id: string, o?: Retry): Promise<Result<Staff>>;
}

async function send(sign: Sign, net: Net, body: Record<string, unknown>, signed?: Signed): Promise<Result<unknown>> {
  let env = signed;
  if (!env) {
    try {
      env = await sign("health-desk", { aud: net.aud, ...body });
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
    attest: (h) => op(attOf, { op: "attest", h }),
    staff: () => op(parseStaff, { op: "staff" }),
    staffAddPass: (pass, name, o) => op(parseStaff, { op: "staff", pass, name }, o),
    staffRemove: (id, o) => op(parseStaff, { op: "staff", remove: id }, o),
  };
}
