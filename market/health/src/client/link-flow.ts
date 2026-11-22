/* 连接设备（后端协议 3.5）：把健康账户（AMK）从本人的一台设备加密交给另一台，两台从此是同一个身份码、同一个收件箱。
   新设备：生成一次性 X25519 和通道号，显示 SBHL1 码，轮询中转；收到后先算核对码给用户核对，确认了才存。
   旧设备：扫到 SBHL1 码，用户确认是自己的设备后，HPKE 封好 AMK 交给中转，显示核对码。
   后端只是中转一份密文，不签名、不认账户。不放界面文字：只返回代码。 */
import { accountOf, b64u, base32, LINK_PREFIX, linkCheck, linkCode, readLinkCode, unb64u } from "@pol/app-kit/health-account";
import type { HealthAccount } from "./lib/account.ts";
import { hpkeOpen, hpkeSeal } from "./lib/health/proto/hpke.ts";
import { type Code, type Net, readReply } from "./lib/health/proto/request.ts";
import type { LinkLog } from "./link-log.ts";

const enc = new TextEncoder();
const INFO = enc.encode("health-link-1");
/** 中转里一份最多留 10 分钟（协议 3.5） */
export const LINK_MS = 10 * 60_000;
const POLL_MS = 2000;

const curve = async () => (await import("@noble/curves/ed25519.js")).x25519;

export interface LinkDeps {
  account: HealthAccount;
  net: Pick<Net, "fetch" | "base">;
  /** This device's record of the links it took part in (link-log.ts) */
  log: Pick<LinkLog, "add">;
  random?: (n: number) => Uint8Array;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** 新设备这一次连接：二维码的文本、等它的通道和一次性私钥 */
export interface Join {
  readonly text: string;
  readonly channel: string;
  readonly pk: Uint8Array;
  readonly sk: Uint8Array;
}
/** 新设备收到、还没存的账户 */
export interface Received {
  readonly amk: Uint8Array;
  readonly account: string;
  /** 两边都显示的核对码（4+4 位数字） */
  readonly check: string;
}

export type Fail = { ok: false; code: Code | "expired" | "invalid" | "stopped" };

export function linkFlow(d: LinkDeps) {
  const random = d.random ?? ((n: number) => crypto.getRandomValues(new Uint8Array(n)));
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = d.now ?? Date.now;
  const url = (channel: string) => `${d.net.base}/h/1/link/${channel}`;

  return {
    /** 新设备：开始一次连接 */
    async join(): Promise<Join> {
      const x = await curve();
      const sk = x.utils.randomSecretKey();
      const pk = x.getPublicKey(sk);
      const channel = base32(random(16));
      return { text: linkCode(channel, pk), channel, pk, sk };
    },

    /** 新设备：等旧设备交来的那一份，最多 LINK_MS；stop() 返回 true 就不等了 */
    async wait(j: Join, stop: () => boolean): Promise<{ ok: true; got: Received } | Fail> {
      const until = now() + LINK_MS;
      while (!stop()) {
        let res: Response | null = null;
        try {
          res = await d.net.fetch(url(j.channel));
        } catch {
          res = null;
        }
        if (res) {
          const r = await readReply<{ ct?: unknown }>(res);
          if (r.ok) {
            const raw = typeof r.body.ct === "string" ? unb64u(r.body.ct) : null;
            if (!raw || raw.length < 33) return { ok: false, code: "invalid" };
            const plain = await hpkeOpen(j.sk, raw.slice(0, 32), raw.slice(32), { info: INFO, aad: enc.encode(j.channel) });
            if (!plain) return { ok: false, code: "invalid" };
            let amk: Uint8Array | null = null;
            try {
              const v = JSON.parse(new TextDecoder().decode(plain)) as { v?: unknown; amk?: unknown };
              amk = v.v === 1 && typeof v.amk === "string" ? unb64u(v.amk) : null;
            } catch {
              amk = null;
            }
            if (!amk || amk.length !== 32) return { ok: false, code: "invalid" };
            const account = accountOf(amk).id;
            return { ok: true, got: { amk, account, check: linkCheck(j.channel, j.pk, account) } };
          }
          if (r.code !== "unknown") return r;
        }
        if (now() >= until) return { ok: false, code: "expired" };
        await sleep(POLL_MS);
      }
      return { ok: false, code: "stopped" };
    },

    /** 新设备：用户核对过核对码，存下这个账户，记一条「从另一台接收」（记不下来不影响连接） */
    async adopt(got: Received): Promise<void> {
      await d.account.adopt(got.amk);
      await d.log.add(got.account, { dir: "got", check: got.check }).catch(() => undefined);
    },

    /** 旧设备：读扫到的码；不是连接码返回 null */
    read: (text: string) => (text.trim().startsWith(LINK_PREFIX) ? readLinkCode(text) : null),

    /** 旧设备：用户确认过是自己的设备，把账户封给它；成功返回核对码 */
    async give(link: { channel: string; pk: Uint8Array }): Promise<{ ok: true; check: string } | Fail> {
      /* 这台还没有账户（从没出示过身份码）：现在建一个，交给新设备 */
      if (!(await d.account.get(true))) return { ok: false, code: "invalid" };
      const amk = await d.account.amk();
      if (!amk) return { ok: false, code: "invalid" };
      /* The account handed over is the one sealed, not the one cached: another tab may have adopted since */
      const account = accountOf(amk);
      const plain = enc.encode(JSON.stringify({ v: 1, amk: b64u(amk) }));
      const { enc: e, ct } = await hpkeSeal(link.pk, plain, { info: INFO, aad: enc.encode(link.channel) });
      const sealed = new Uint8Array(e.length + ct.length);
      sealed.set(e);
      sealed.set(ct, e.length);
      let res: Response;
      try {
        res = await d.net.fetch(url(link.channel), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ct: b64u(sealed) }),
        });
      } catch {
        return { ok: false, code: "network" };
      }
      const r = await readReply(res);
      if (!r.ok) return r;
      const check = linkCheck(link.channel, link.pk, account.id);
      /* The relay has it now: this device can't know whether the new one confirms (the record says so) */
      await d.log.add(account.id, { dir: "gave", check }).catch(() => undefined);
      return { ok: true, check };
    },
  };
}

export type LinkFlow = ReturnType<typeof linkFlow>;
