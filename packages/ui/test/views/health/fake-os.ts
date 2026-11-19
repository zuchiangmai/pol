/* 测试用的假 os：形状照 src/lib/os.d.ts 的 OsHandle，只做健康模块用到的那几样。
   detach 用 src/lib/record.js 的 make 真签（at 取注入的 now），其余用 Map 和 WebCrypto 凑。 */
import { createHash } from "node:crypto";
import type { HealthOs } from "../../../src/views/health/lib/health/os.ts";
import type { Rec } from "../../../src/views/health/lib/types.ts";
import { b64url, KEY_PREFIX, keyStringOf, restoreKey } from "../../../src/views/health/lib/v02/did.js";
import { inception, make } from "../../../src/views/health/lib/v02/record.js";
import { fingerprint, unb64url } from "../../../src/views/health/lib/v02/sign.js";

// pol: V0.2's key type (src/lib/types Key) is not carried; did.js is untyped here.
type Key = any;

export const keyOf = async (fill: number): Promise<Key> => {
  const seed = new Uint8Array(32).fill(fill);
  const sum = createHash("sha256")
    .update(Buffer.concat([Buffer.from(KEY_PREFIX), seed]))
    .digest()
    .subarray(0, 4);
  return restoreKey(keyStringOf(Uint8Array.from([...seed, ...sum])));
};

export type DidInfo = Awaited<ReturnType<HealthOs["didOf"]>>;

export interface FakeOsOptions {
  /** 本人钥匙的种子字节（默认 7） */
  fill?: number;
  /** 注入的时钟 */
  now?: () => number;
  /** os.didOf 返回什么；默认 null（没迁移过） */
  did?: DidInfo | (() => DidInfo | Promise<DidInfo>);
  /** account.ready() 的值 */
  ready?: boolean;
}

export interface FakeOs extends HealthOs {
  /** 草稿区的底层 Map：测试直接看有哪些键 */
  store: Map<string, unknown>;
  /** 每次 detach 签出来的东西，按顺序 */
  detached: Rec[];
  /** 设成 true：detach 抛错，像用户在应用卡上收回了写入许可 */
  denyDetach: boolean;
  /** 改 didOf 的返回 */
  setDid(d: FakeOsOptions["did"]): void;
  /** 换签名钥匙（模拟身份迁移后签名鑰匙变了）；id 不变 */
  rekey(fill: number): Promise<void>;
  readonly signer: Key;
  /** 各个调用的次数 */
  calls: { didOf: number; save: number; detach: number };
  /** pol: what didOf was asked, in order */
  didOfArgs: [string, string | undefined][];
  savedNotes: string[];
}

const aesKey = () => crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
const cat = (a: Uint8Array, b: Uint8Array) => {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
};

export async function fakeOs(opts: FakeOsOptions = {}): Promise<FakeOs> {
  const now = opts.now ?? Date.now;
  let signer = await keyOf(opts.fill ?? 7);
  /* 身份号由开户那把钥匙算出：之后换签名钥匙，id 不变 */
  const id = await fingerprint((await inception(signer)).rec.e);
  const key = await aesKey();
  const store = new Map<string, unknown>();
  let didSrc = opts.did ?? null;
  const calls = { didOf: 0, save: 0, detach: 0 };
  const didOfArgs: [string, string | undefined][] = [];
  const savedNotes: string[] = [];
  const iv = () => crypto.getRandomValues(new Uint8Array(12));
  const bs = (u: Uint8Array) => u as unknown as BufferSource;

  const os = {
    store,
    detached: [] as Rec[],
    denyDetach: false,
    calls,
    didOfArgs,
    savedNotes,
    get signer() {
      return signer;
    },
    setDid(d: FakeOsOptions["did"]) {
      didSrc = d ?? null;
    },
    async rekey(fill: number) {
      signer = await keyOf(fill);
    },
    me: () => ({ id, name: "tester" }),
    async detach(type: string, body: unknown = {}): Promise<Rec> {
      calls.detach++;
      if (os.denyDetach) throw new Error(`写入 ${type} 的权限已撤回`);
      const { rec } = await make(signer, id, type, body, { at: now() });
      os.detached.push(rec);
      return rec;
    },
    async didOf(who: string, did?: string): Promise<DidInfo> {
      calls.didOf++;
      didOfArgs.push([who, did]);
      return typeof didSrc === "function" ? await didSrc() : didSrc;
    },
    account: {
      ready: () => opts.ready ?? true,
      async save(note?: string) {
        calls.save++;
        if (note) savedNotes.push(note);
        return opts.ready ?? true;
      },
    } as unknown,
    scratch: {
      get: async (k: string) => store.get(k),
      set: async (k: string, v: unknown) => {
        if (v === undefined) store.delete(k);
        else store.set(k, v);
      },
    },
    box: {
      async seal(value: unknown) {
        const n = iv();
        const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: bs(n) }, key, new TextEncoder().encode(JSON.stringify(value))));
        return `${b64url(n)}.${b64url(ct)}`;
      },
      async open(sealed: string) {
        const [n, ct] = sealed.split(".");
        const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bs(unb64url(n as string)) }, key, bs(unb64url(ct as string)));
        return JSON.parse(new TextDecoder().decode(pt));
      },
      async sealFile(bytes: Uint8Array) {
        const n = iv();
        return cat(n, new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: bs(n) }, key, bs(bytes))));
      },
      async openFile(bytes: Uint8Array) {
        return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bs(bytes.subarray(0, 12)) }, key, bs(bytes.subarray(12))));
      },
    },
  };
  return os as unknown as FakeOs;
}
