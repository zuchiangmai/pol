/* 钥匙与草稿区：第一次点「身份码」才生成 X25519 钥匙（协议 1），私钥用 os.box.seal 封好存草稿区；
   开机、挂上、createKeyStore 都不生成、不登记、不发请求、不读草稿区。
   游标（每把公钥一个）和丢弃份数也在这里。不放界面文字：只返回代码。 */
import { b64url } from "../../v02/did.js";
import { unb64url } from "../../v02/sign.js";
import type { HealthOs } from "../os.ts";
import { encodeIdentity } from "../proto/qr.ts";
import { type Failure, type Net, type PostOptions, post, type Result, send } from "../proto/request.ts";

/* 草稿区的键（os.scratch 自己会加应用前缀） */
const K_SEALED = "x25519";
const K_REGISTERED = "registered";
const kCursor = (pk: string) => `cursor:${pk}`;
const kDrops = (pk: string) => `drops:${pk}`;

/* @noble 不许静态引进首屏（test/ed25519.test.mjs 卡）：第一次生成时才取 */
const curve = async () => (await import("@noble/curves/ed25519.js")).x25519;

interface Pair {
  sk: Uint8Array;
  pk: Uint8Array;
}

export type IdentityResult = { ok: true; text: string; pk: string } | Failure;

export interface KeyStore {
  /** 已登记成功的公钥（b64url）；没有钥匙或没登记成功是 null。只读，不生成 */
  registeredPk(): Promise<string | null>;
  /** 私钥（给收件箱解密用）；没有钥匙是 null。只读，不生成 */
  secret(): Promise<Uint8Array | null>;
  /** 照协议 3.1 登记签名钥匙和加密公钥；钥匙没有就先生成。{} 才算成功 */
  register(): Promise<{ ok: true; pk: string } | Failure>;
  /** 点「身份码」：直接用 sibian 的身份（不问名字、不要求保存账号）→ 登记 → 成功才返回码的文本（qr() 在界面层） */
  identityCode(): Promise<IdentityResult>;
  /** 签名请求，收到 auth 时调 register 再试一次（协议 0.1） */
  post<T = Record<string, unknown>>(
    path: string,
    type: string,
    body: Record<string, unknown>,
    opts?: Pick<PostOptions, "retryOn" | "signed">,
  ): Promise<Result<T>>;
  cursor(pk: string): Promise<number | null>;
  setCursor(pk: string, seq: number): Promise<void>;
  resetCursor(pk: string): Promise<void>;
  drops(pk: string): Promise<number>;
  addDrop(pk: string): Promise<void>;
}

export function createKeyStore(os: HealthOs, net: Net): KeyStore {
  const load = async (): Promise<Pair | null> => {
    const sealed = await os.scratch.get(K_SEALED);
    if (typeof sealed !== "string") return null;
    const v = (await os.box.open(sealed)) as { sk: string; pk: string };
    return { sk: unb64url(v.sk), pk: unb64url(v.pk) };
  };
  const generate = async (): Promise<Pair> => {
    const x25519 = await curve();
    const sk = x25519.utils.randomSecretKey();
    const pk = x25519.getPublicKey(sk);
    await os.scratch.set(K_SEALED, await os.box.seal({ sk: b64url(sk), pk: b64url(pk) }));
    return { sk, pk };
  };

  const registerOnce = async (): Promise<{ ok: true; pk: string } | Failure> => {
    const pair = (await load()) ?? (await generate());
    const pk = b64url(pair.pk);
    /* 沒迁移过（os.didOf 给 null）不带 did；有就带 {log, witness}（开发指导 9 的 P1 暂定形状） */
    const d = await os.didOf(os.me().id);
    const body: Record<string, unknown> = { pk, ...(d ? { did: { log: d.log, witness: d.witness } } : {}) };
    const r = await send<Record<string, unknown>>(os, net, "/h/1/key", "health/key", body);
    if (!r.ok) return r;
    if (Object.keys(r.body).length) return { ok: false, code: "server" };
    await os.scratch.set(K_REGISTERED, pk);
    return { ok: true, pk };
  };

  /* 同一时刻只有一次在跑：连点两下，或身份码页和自助页同时第一次打开，各自 generate() 会生成两把钥匙，
     后一把盖掉前一把，已经显示出去的二维码里的公钥就没有对应的私钥了（审核 C9） */
  let inflight: Promise<{ ok: true; pk: string } | Failure> | null = null;
  const register = (): Promise<{ ok: true; pk: string } | Failure> => {
    inflight ??= registerOnce().finally(() => {
      inflight = null;
    });
    return inflight;
  };

  const store: KeyStore = {
    async registeredPk() {
      const pair = await load();
      if (!pair) return null;
      const pk = b64url(pair.pk);
      return (await os.scratch.get(K_REGISTERED)) === pk ? pk : null;
    },
    async secret() {
      return (await load())?.sk ?? null;
    },
    register,
    async identityCode() {
      const r = await register();
      if (!r.ok) return r;
      return { ok: true, pk: r.pk, text: encodeIdentity(os.me().id, unb64url(r.pk)) };
    },
    post: (path, type, body, opts = {}) => post(os, net, path, type, body, { ...opts, reregister: register }),
    async cursor(pk) {
      const v = await os.scratch.get(kCursor(pk));
      return typeof v === "number" ? v : null;
    },
    setCursor: async (pk, seq) => void (await os.scratch.set(kCursor(pk), seq)),
    resetCursor: async (pk) => void (await os.scratch.set(kCursor(pk), undefined)),
    async drops(pk) {
      const v = await os.scratch.get(kDrops(pk));
      return typeof v === "number" ? v : 0;
    },
    addDrop: async (pk) => void (await os.scratch.set(kDrops(pk), (await store.drops(pk)) + 1)),
  };
  return store;
}
