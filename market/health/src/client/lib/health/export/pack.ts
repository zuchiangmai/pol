/* 导出包（需求 7、开发指导 M1 第 10 步，格式见待定 P9）。只用 WebCrypto，流式：不把整个库读进内存。
     明文流 = 带长度的分帧（db.sqlite 明文库、blobs/<sha256>、manifest.json）：
              0x01 u16be(名字长) 名字(UTF-8) ‖ 若干 0x02 u32be(长度≤1 MiB) 数据 ‖ 0x03（这个文件结束）…… 最后 0x00（流结束）。
              不用 zip：fflate 的流式解包靠扫描 PK\\x07\\x08 判断条目结束，数据里恰好有这四个字节（备份里的原始文件可能就是 zip、PDF）就会悄悄截断；分帧里没有任何靠扫描的东西
     key    = PBKDF2-SHA256(密码 UTF-8, salt 16 字节, iter 次) -> AES-256-GCM
     文件   = 头一行 JSON {"fmt":"zu-health-export","v":1,"kdf":"PBKDF2-SHA256","iter":600000,"salt":b64,"prefix":b64,"chunk":4194304} + "\n"
              然后每块：u32be(密文长度) ‖ AES-GCM(iv = prefix(8 字节) ‖ u32be(序号), aad = SHA-256(头一行的字节，不含换行) ‖ u32be(序号) ‖ u8(是否最后一块), 明文块)
   序号进 iv 和 aad，「最后一块」进 aad：调换、重复、截掉最后一块、在后面接东西，都会认证失败。
   明文块恒为 chunk 字节，最后一块 1..chunk 字节（整个明文为空时是 0 字节的一块），所以截断一定会被发现。
   读的一方先看有没有下一个字节来决定「是不是最后一块」，再解密一次；错密码、被改的头、被改的块都只报 auth。 */
export const PACK_FORMAT = "zu-health-export";
/** 2026-11-18 以前写的备份用旧名字（品牌改成 ZU），照样认得，不然用户手上的旧备份就还原不了 */
const LEGACY_FORMATS: readonly string[] = ["sibian-health-export"];
export const DEFAULT_ITER = 600_000;
export const DEFAULT_CHUNK = 4 * 1024 * 1024;
const MAX_ITER = 10_000_000;
const MAX_CHUNK = 64 * 1024 * 1024;
const MAX_HEADER = 4096;
const TAG = 16;

export type PackErrorCode = "format" | "auth" | "truncated" | "container";
export class PackError extends Error {
  code: PackErrorCode;
  constructor(code: PackErrorCode) {
    super(code);
    this.code = code;
    this.name = "PackError";
  }
}

type Bytes = Uint8Array;
// pol: TypeScript 7 tells an ArrayBuffer from a SharedArrayBuffer behind a Uint8Array, and WebCrypto takes only the first.
const bs = (u: Uint8Array): Uint8Array<ArrayBuffer> =>
  u.buffer instanceof ArrayBuffer ? new Uint8Array(u.buffer, u.byteOffset, u.byteLength) : new Uint8Array(u);
type Source<T> = Iterable<T> | AsyncIterable<T>;

export interface PackEntry {
  name: string;
  data: Bytes | Source<Bytes>;
  /** 已经压缩过的内容（原始文件）只存不压 */
  store?: boolean;
}

export interface PackOptions {
  iter?: number;
  chunk?: number;
  /** 测试用：写成别的格式名（验旧备份还认得） */
  format?: string;
  /** 测试用：固定 salt / prefix */
  salt?: Bytes;
  prefix?: Bytes;
}

export interface UnpackPiece {
  name: string;
  chunk: Bytes;
  /** 这个文件的最后一块（chunk 可能为空） */
  final: boolean;
}

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (b: Bytes): string => btoa(String.fromCharCode(...b));
const unb64 = (s: string): Bytes => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function u32(n: number): Bytes {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n);
  return b;
}
function concat(parts: readonly Bytes[]): Bytes {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
async function* each<T>(s: Source<T>): AsyncGenerator<T> {
  for await (const x of s) yield x;
}

async function deriveKey(password: string, salt: Bytes, iter: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: bs(salt), iterations: iter },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function aad(headerHash: Bytes, seq: number, last: boolean): Promise<Bytes> {
  return concat([headerHash, u32(seq), Uint8Array.of(last ? 1 : 0)]);
}
const ivOf = (prefix: Bytes, seq: number): Bytes => concat([prefix, u32(seq)]);

/* ---------- 明文分帧流 ---------- */

const T_END = 0;
const T_FILE = 1;
const T_DATA = 2;
const T_DONE = 3;
const SEG = 1024 * 1024;
const MAX_NAME = 512;

async function* frameStream(entries: Source<PackEntry>): AsyncGenerator<Bytes> {
  for await (const e of each(entries)) {
    const name = enc.encode(e.name);
    if (!name.length || name.length > MAX_NAME) throw new PackError("container");
    yield concat([Uint8Array.of(T_FILE, name.length >> 8, name.length & 255), name]);
    const data = e.data instanceof Uint8Array ? [e.data] : e.data;
    for await (const part of each(data)) {
      for (let o = 0; o < part.length; o += SEG) {
        const seg = part.subarray(o, Math.min(part.length, o + SEG));
        yield concat([Uint8Array.of(T_DATA), u32(seg.length), seg]);
      }
    }
    yield Uint8Array.of(T_DONE);
  }
  yield Uint8Array.of(T_END);
}

/** 把任意切法的字节流切成每块 chunk 字节，最后一块 1..chunk（整个流为空时 0）。 */
async function* rechunk(src: Source<Bytes>, chunk: number): AsyncGenerator<{ data: Bytes; last: boolean }> {
  let buf: Bytes[] = [];
  let len = 0;
  const take = (n: number): Bytes => {
    const out = new Uint8Array(n);
    let o = 0;
    while (o < n) {
      const head = buf[0] as Bytes;
      const need = n - o;
      if (head.length <= need) {
        out.set(head, o);
        o += head.length;
        buf.shift();
      } else {
        out.set(head.subarray(0, need), o);
        buf[0] = head.subarray(need);
        o = n;
      }
    }
    len -= n;
    return out;
  };
  for await (const part of each(src)) {
    if (!part.length) continue;
    buf.push(part);
    len += part.length;
    while (len > chunk) yield { data: take(chunk), last: false };
  }
  yield { data: len ? take(len) : new Uint8Array(0), last: true };
  buf = [];
}

/** 打包并加密。每产出一块就 yield 一次，调用方边写边存。 */
export async function* packExport(entries: Source<PackEntry>, password: string, opts: PackOptions = {}): AsyncGenerator<Bytes> {
  const iter = opts.iter ?? DEFAULT_ITER;
  const chunk = opts.chunk ?? DEFAULT_CHUNK;
  if (!Number.isInteger(iter) || iter < 1 || iter > MAX_ITER || !Number.isInteger(chunk) || chunk < 1 || chunk > MAX_CHUNK)
    throw new PackError("format");
  const salt = opts.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const prefix = opts.prefix ?? crypto.getRandomValues(new Uint8Array(8));
  const headerBytes = enc.encode(
    JSON.stringify({ fmt: opts.format ?? PACK_FORMAT, v: 1, kdf: "PBKDF2-SHA256", iter, salt: b64(salt), prefix: b64(prefix), chunk }),
  );
  const headerHash = new Uint8Array(await crypto.subtle.digest("SHA-256", headerBytes));
  const key = await deriveKey(password, salt, iter);
  yield concat([headerBytes, Uint8Array.of(10)]);
  let seq = 0;
  for await (const { data, last } of rechunk(frameStream(entries), chunk)) {
    const ct = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: bs(ivOf(prefix, seq)), additionalData: bs(await aad(headerHash, seq, last)) },
        key,
        bs(data),
      ),
    );
    yield concat([u32(ct.length), ct]);
    seq++;
  }
}

/* ---------- 读 ---------- */

class Reader {
  private it: AsyncIterator<Bytes>;
  private parts: Bytes[] = [];
  private total = 0;
  private done = false;
  constructor(src: Source<Bytes>) {
    this.it = each(src)[Symbol.asyncIterator]();
  }
  private async fill(): Promise<boolean> {
    if (this.done) return false;
    const r = await this.it.next();
    if (r.done) {
      this.done = true;
      return false;
    }
    if (r.value.length) {
      this.parts.push(r.value);
      this.total += r.value.length;
    }
    return true;
  }
  private take(n: number): Bytes {
    const out = new Uint8Array(n);
    let o = 0;
    while (o < n) {
      const head = this.parts[0] as Bytes;
      const need = n - o;
      if (head.length <= need) {
        out.set(head, o);
        o += head.length;
        this.parts.shift();
      } else {
        out.set(head.subarray(0, need), o);
        this.parts[0] = head.subarray(need);
        o = n;
      }
    }
    this.total -= n;
    return out;
  }
  /** 恰好 n 字节；流在中间结束返回 null */
  async exact(n: number): Promise<Bytes | null> {
    while (this.total < n) if (!(await this.fill())) return null;
    return this.take(n);
  }
  async atEnd(): Promise<boolean> {
    while (!this.total) if (!(await this.fill())) return true;
    return false;
  }
  /** 读到换行为止（不含），最多 max 字节 */
  async line(max: number): Promise<Bytes | null> {
    for (;;) {
      let off = 0;
      for (const p of this.parts) {
        const i = p.indexOf(10);
        if (i >= 0) {
          const line = this.take(off + i);
          this.take(1);
          return line;
        }
        off += p.length;
      }
      if (this.total > max || !(await this.fill())) return null;
    }
  }
}

interface Header {
  iter: number;
  salt: Bytes;
  prefix: Bytes;
  chunk: number;
}

function parseHeader(bytes: Bytes): Header {
  let h: Record<string, unknown>;
  try {
    h = JSON.parse(dec.decode(bytes));
  } catch {
    throw new PackError("format");
  }
  if (!h || (h.fmt !== PACK_FORMAT && !LEGACY_FORMATS.includes(h.fmt as string)) || h.v !== 1 || h.kdf !== "PBKDF2-SHA256")
    throw new PackError("format");
  const { iter, chunk } = h;
  if (typeof iter !== "number" || !Number.isInteger(iter) || iter < 1 || iter > MAX_ITER) throw new PackError("format");
  if (typeof chunk !== "number" || !Number.isInteger(chunk) || chunk < 1 || chunk > MAX_CHUNK) throw new PackError("format");
  if (typeof h.salt !== "string" || typeof h.prefix !== "string") throw new PackError("format");
  try {
    const salt = unb64(h.salt);
    const prefix = unb64(h.prefix);
    if (salt.length !== 16 || prefix.length !== 8) throw new PackError("format");
    return { iter, chunk, salt, prefix };
  } catch {
    throw new PackError("format");
  }
}

/** 解密并解包。按文件分块 yield；任何一块认证失败就抛 PackError，之前已经 yield 的块调用方要自己丢弃。 */
export async function* unpackExport(source: Source<Bytes>, password: string): AsyncGenerator<UnpackPiece> {
  const r = new Reader(source);
  const headerBytes = await r.line(MAX_HEADER);
  if (!headerBytes) throw new PackError("format");
  const h = parseHeader(headerBytes);
  const headerHash = new Uint8Array(await crypto.subtle.digest("SHA-256", bs(headerBytes)));
  const key = await deriveKey(password, h.salt, h.iter);

  /* 分帧解析：明文块的边界和帧的边界无关，所以按字节喂给一个小状态机 */
  const pieces: UnpackPiece[] = [];
  let buf: Bytes = new Uint8Array(0);
  let state: "type" | "nameLen" | "name" | "dataLen" | "data" | "end" = "type";
  let need = 1;
  let cur: string | null = null;
  let ended = false;
  const feed = (plain: Bytes): void => {
    buf = buf.length ? concat([buf, plain]) : plain;
    for (;;) {
      if (ended) {
        if (buf.length) throw new PackError("container"); /* 流结束帧后面不许有东西 */
        return;
      }
      if (state === "data") {
        if (!buf.length) return;
        const n = Math.min(need, buf.length);
        pieces.push({ name: cur as string, chunk: buf.subarray(0, n), final: false });
        buf = buf.subarray(n);
        need -= n;
        if (need === 0) {
          state = "type";
          need = 1;
        }
        continue;
      }
      if (buf.length < need) return;
      const head = buf.subarray(0, need);
      buf = buf.subarray(need);
      if (state === "type") {
        const t = head[0];
        if (t === T_END) {
          if (cur !== null) throw new PackError("container");
          ended = true;
        } else if (t === T_FILE) {
          if (cur !== null) throw new PackError("container");
          state = "nameLen";
          need = 2;
        } else if (t === T_DATA) {
          if (cur === null) throw new PackError("container");
          state = "dataLen";
          need = 4;
        } else if (t === T_DONE) {
          if (cur === null) throw new PackError("container");
          pieces.push({ name: cur, chunk: new Uint8Array(0), final: true });
          cur = null;
        } else throw new PackError("container");
      } else if (state === "nameLen") {
        const n = ((head[0] as number) << 8) | (head[1] as number);
        if (!n || n > MAX_NAME) throw new PackError("container");
        state = "name";
        need = n;
      } else if (state === "name") {
        cur = dec.decode(head);
        state = "type";
        need = 1;
      } else if (state === "dataLen") {
        const n = new DataView(head.buffer, head.byteOffset, 4).getUint32(0);
        if (n > SEG) throw new PackError("container");
        state = n ? "data" : "type";
        need = n || 1;
      }
    }
  };

  let seq = 0;
  for (;;) {
    const lenBytes = await r.exact(4);
    if (!lenBytes) throw new PackError("truncated");
    const len = new DataView(lenBytes.buffer, lenBytes.byteOffset, 4).getUint32(0);
    if (len < TAG || len > h.chunk + TAG) throw new PackError("format"); /* 先看长度再分配，免得被头撑爆内存 */
    const ct = await r.exact(len);
    if (!ct) throw new PackError("truncated");
    const last = await r.atEnd();
    let plain: Bytes;
    try {
      plain = new Uint8Array(
        await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: bs(ivOf(h.prefix, seq)), additionalData: bs(await aad(headerHash, seq, last)) },
          key,
          bs(ct),
        ),
      );
    } catch {
      throw new PackError("auth");
    }
    seq++;
    feed(plain);
    if (last && !ended) throw new PackError("container"); /* 最后一块认证过了，但帧没有以「流结束」收尾 */
    while (pieces.length) yield pieces.shift() as UnpackPiece;
    if (last) break;
  }
}

/** 小工具：把 unpackExport 的结果按文件名收齐（测试和小文件用，大文件请边收边写）。 */
export async function collect(pieces: AsyncIterable<UnpackPiece>): Promise<Map<string, Bytes>> {
  const parts = new Map<string, Bytes[]>();
  for await (const p of pieces) {
    const l = parts.get(p.name) ?? [];
    l.push(p.chunk);
    parts.set(p.name, l);
  }
  return new Map([...parts].map(([k, v]) => [k, concat(v)]));
}
