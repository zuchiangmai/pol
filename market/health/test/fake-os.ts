/* 测试用的假 os：健康模块用到的那几样（HealthOs：me、box、scratch、detach），用 Map 和 WebCrypto 凑。
   detach 不真签：记下签了什么，交回一份带编号的假 JWS（真签名在 lib/account.ts，见 account.test.ts）。
   keyOf 给检测室网关的 Ed25519 钥匙（did:key），signBytes 用它签结果。 */
import { ed25519 } from "@noble/curves/ed25519.js";
import type { Scratch } from "../src/client/lib/account.ts";
import type { BoxApi } from "../src/client/lib/box.ts";
import type { RequestSigner } from "../src/client/lib/health/proto/request.ts";
import { b64url, unb64url } from "../src/client/lib/sig.ts";

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let s = "";
  while (n > 0n) {
    s = (B58[Number(n % 58n)] as string) + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = `1${s}`;
  }
  return s;
}

/** A gateway's key: its did:key and the seed it signs with. */
export interface GatewayKey {
  readonly did: string;
  readonly seed: Uint8Array;
}
export const keyOf = async (fill: number): Promise<GatewayKey> => {
  const seed = new Uint8Array(32).fill(fill);
  const pub = ed25519.getPublicKey(seed);
  return { did: `did:key:z${base58(Uint8Array.from([0xed, 0x01, ...pub]))}`, seed };
};
export const signBytes = async (key: GatewayKey, bytes: Uint8Array): Promise<Uint8Array> => ed25519.sign(bytes, key.seed);

export interface FakeOsOptions {
  /** 注入的时钟 */
  now?: () => number;
}

/** What detach was given, and what it handed back. */
export interface Detached {
  readonly jws: string;
  readonly type: string;
  readonly body: Record<string, unknown>;
}

export interface FakeOs {
  me(): { id: string; name: string };
  box: BoxApi;
  scratch: Scratch;
  detach: RequestSigner["detach"];
  /** 草稿区的底层 Map：测试直接看有哪些键 */
  store: Map<string, unknown>;
  /** 每次 detach 交回的东西，按顺序 */
  detached: Detached[];
  /** 设成 true：detach 抛错，签不出来 */
  denyDetach: boolean;
  /** 各个调用的次数 */
  calls: { detach: number };
}

const aesKey = () => crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);

export async function fakeOs(opts: FakeOsOptions = {}): Promise<FakeOs> {
  const now = opts.now ?? Date.now;
  const key = await aesKey();
  const store = new Map<string, unknown>();
  const calls = { detach: 0 };
  const iv = () => crypto.getRandomValues(new Uint8Array(12));
  const os: FakeOs = {
    store,
    detached: [],
    denyDetach: false,
    calls,
    me: () => ({ id: "did:zu:tester", name: "tester" }),
    async detach(type: string, body: Record<string, unknown> = {}) {
      calls.detach++;
      if (os.denyDetach) throw new Error(`cannot sign ${type}`);
      const rec = {
        jws: `fake.${b64url(new TextEncoder().encode(JSON.stringify({ type, at: now(), ...body })))}.${calls.detach}`,
        type,
        body,
      };
      os.detached.push(rec);
      return { jws: rec.jws };
    },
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
        const ct = new Uint8Array(
          await crypto.subtle.encrypt({ name: "AES-GCM", iv: n }, key, new TextEncoder().encode(JSON.stringify(value))),
        );
        return `${b64url(n)}.${b64url(ct)}`;
      },
      async open(sealed: string) {
        const [n, ct] = sealed.split(".");
        const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64url(n ?? "") }, key, unb64url(ct ?? ""));
        return JSON.parse(new TextDecoder().decode(pt));
      },
      async sealFile(bytes: Uint8Array) {
        const n = iv();
        const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: n }, key, new Uint8Array(bytes)));
        const out = new Uint8Array(n.length + ct.length);
        out.set(n);
        out.set(ct, n.length);
        return out;
      },
      async openFile(bytes: Uint8Array) {
        return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12) }, key, bytes.slice(12)));
      },
    },
  };
  return os;
}
