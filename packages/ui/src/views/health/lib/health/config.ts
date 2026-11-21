/* 健康应用的内建配置（开发指导 1.2、协议 0）：后端地址、aud、检测室公钥清单。不放界面文字。
   生产配置写在下面的 PROD 里，随代码走 PR → CI → 发布，部署不需要任何环境变量（后端地址和公钥都是公开信息，不是秘密；
   公钥清单是信任根，改它本来就该过审核）。换后端域名或换网关钥匙，改 PROD 的一行再发一版。
   现在填的是测试值（开发指导 D5 还没定），正式上线前换成正式后端和正式网关的 did:key，并按 scripts/origin-rules.mjs 的规则登记 ALLOW。
   没有检测室公钥清单时（未配置）收件循环不发任何请求，也不会丢弃任何东西。 */
import { unb64u } from "@pol/app-kit/health-account";
import { HEALTH_ATT_KEYS, HEALTH_BACKEND } from "@pol/app-kit/views/health-backend";
import { isEd25519Key } from "../v02/did.js";
import type { LabKey } from "./proto/result.ts";

export interface HealthConfig {
  /** 后端地址，不带末尾斜杠 */
  base: string;
  /** body.aud：后端地址的 host（带端口） */
  aud: string;
  /** App 内建的检测室公钥：每个网关一把，注明它签 lab: 还是 room: */
  labKeys: LabKey[];
  /** 后端的附签公钥（32 字节，协议 2.1）：手工录入的结果只认它签的附签；没有就是附签「未配置」 */
  attKey: Uint8Array | null;
}

const hostOf = (base: string): string => new URL(base).host;
const keyOf = (b64: string | undefined): Uint8Array | null => {
  const k = b64 ? unb64u(b64.trim()) : null;
  return k && k.length === 32 ? k : null;
};
const make = (base: string, labKeys: LabKey[], att?: string): HealthConfig => ({ base, aud: hostOf(base), labKeys, attKey: keyOf(att) });

/** 本机开发：后端 `HEALTH_HOST=localhost:8787`，网关用 `edge-node keygen` 生成钥匙后把 did:key 填进来 */
export const DEV: HealthConfig = make("http://localhost:8787", []);
/** 生产（现为测试值）：后端 + 一台检测室网关的签名公钥（`edge-node did <钥匙文件>` 打印的 did:key）。 */
export const PROD: HealthConfig | null = make(
  HEALTH_BACKEND,
  [{ key: "did:key:z6MkmpEvQWbkRbSWwtJyRbKK1qH4jCneVsuFt9knU8ZCdDsq", may: ["lab"] }],
  HEALTH_ATT_KEYS[HEALTH_BACKEND],
);

export const isConfigured = (c: HealthConfig | null): c is HealthConfig => !!c && c.labKeys.length > 0 && /^https?:\/\//.test(c.base);

/** 本机联调用的可选覆盖（部署不用，不设就不生效）：VITE_HEALTH_BACKEND 后端地址；VITE_HEALTH_LAB_KEYS 检测室公钥，逗号或分号分隔，每把写成 `did:key:…:lab`、`:room` 或 `:lab+room`。
    不改源码、不改 vite.config.ts。 */
export function envConfig(env: Record<string, string | undefined>): HealthConfig | null {
  const raw = env.VITE_HEALTH_BACKEND?.trim();
  if (!raw) return null;
  let base: string;
  try {
    const u = new URL(raw);
    if (!/^https?:$/.test(u.protocol)) return null;
    base = u.origin + u.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
  const labKeys: LabKey[] = [];
  for (const part of (env.VITE_HEALTH_LAB_KEYS ?? "").split(/[,;]/)) {
    if (!part.trim()) continue;
    const m = /^\s*(did:key:z[1-9A-HJ-NP-Za-km-z]+):((?:lab|room)(?:\+(?:lab|room))*)\s*$/.exec(part);
    /* 写坏的钥匙（被 shell 小写、截断、前缀不对）整个构建当作没配置：用一把写坏的钥匙，每份检测结果都会被当成「钥匙不在清单里」丢弃，游标推过去就收不回来了 */
    if (!m || !isEd25519Key(m[1])) {
      console.error(`VITE_HEALTH_LAB_KEYS 里有写坏的一项，健康应用按未配置处理：${part.trim().slice(0, 24)}…`);
      return null;
    }
    labKeys.push({ key: m[1] as string, may: [...new Set((m[2] as string).split("+"))] as LabKey["may"] });
  }
  /* 附签公钥：VITE_HEALTH_ATT_KEY 给了就用它，否则用内建的、属于这个后端的那把 */
  return make(base, labKeys, env.VITE_HEALTH_ATT_KEY ?? HEALTH_ATT_KEYS[base]);
}

const seen = new Map<string, HealthConfig | null>();

/** 现在用哪份：环境变量给了就用它（只在本机联调设），否则开发构建用 DEV，其余用 PROD。
    同样的环境永远返回同一个对象：界面的 useMemo / useEffect 拿它当依赖，每次渲染换一个新对象就会无限重跑（服务台曾因此对后端发了几万次登记）。 */
export function healthConfig(dev: boolean, env: Record<string, string | undefined> = import.meta.env): HealthConfig | null {
  const k = `${dev}|${env.VITE_HEALTH_BACKEND ?? ""}|${env.VITE_HEALTH_LAB_KEYS ?? ""}|${env.VITE_HEALTH_ATT_KEY ?? ""}`;
  if (!seen.has(k)) seen.set(k, envConfig(env) ?? (dev ? DEV : PROD));
  return seen.get(k) ?? null;
}
