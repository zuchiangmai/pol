/* 数据库密钥（需求 6、开发指导 M1 第 2 步）：随机 32 字节，用 os.box.seal 封好存草稿区；明文只在主线程解封后经 postMessage 给 worker。
   没有就生成。草稿区里只有封好的串，没有明文字节。 */
import type { Scratch } from "../lib/account.ts";
import type { BoxApi } from "../lib/box.ts";

const K_DBKEY = "dbkey";

export const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export const fromHex = (s: string): Uint8Array => Uint8Array.from(s.match(/../g) ?? [], (h) => Number.parseInt(h, 16));

/** OPFS 里这个身份的目录：health/<身份号前 16 位>（一个库 = 一个人） */
export const dirOf = (uid: string): string => `health/${uid.slice(0, 16)}`;

/** 取库密钥（64 个小写十六进制字符）。没有就生成并封存。草稿区有但解不开（换过钥匙、存坏了）会抛错：不能悄悄换一把，旧库就打不开了 */
export async function getDbKey(os: { scratch: Scratch; box: BoxApi }): Promise<string> {
  const sealed = await os.scratch.get(K_DBKEY);
  if (typeof sealed === "string") {
    const v = (await os.box.open(sealed)) as { k?: unknown };
    if (typeof v?.k === "string" && /^[0-9a-f]{64}$/.test(v.k)) return v.k;
    throw new Error("dbkey");
  }
  const k = toHex(crypto.getRandomValues(new Uint8Array(32)));
  await os.scratch.set(K_DBKEY, await os.box.seal({ k }));
  return k;
}

/** 草稿区里有没有库密钥（不生成，不解封）：首页判断「这台设备上有没有开过库」 */
export const hasDbKey = async (os: { scratch: Scratch }): Promise<boolean> => typeof (await os.scratch.get(K_DBKEY)) === "string";
