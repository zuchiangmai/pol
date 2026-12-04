import type { HealthOs } from "../lib/health/os.ts";

const K_DBKEY = "dbkey";

export const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export const fromHex = (s: string): Uint8Array => Uint8Array.from(s.match(/../g) ?? [], (h) => Number.parseInt(h, 16));

/** OPFS 里这个身份的目录：health/<身份号前 16 位>（一个库 = 一个人） */
export const dirOf = (uid: string): string => `health/${uid.slice(0, 16)}`;

/** The part of the Web Locks API used here (navigator.locks); tests give a stand-in */
export interface KeyLocks {
  request<T>(name: string, fn: () => Promise<T>): Promise<T>;
}

const defaultLocks = (): KeyLocks | undefined => {
  const l = typeof navigator !== "undefined" ? navigator.locks : undefined;
  return l ? { request: (name, fn) => l.request(name, () => fn()) } : undefined;
};

/** 取库密钥（64 个小写十六进制字符）。没有就生成并封存。草稿区有但解不开（换过钥匙、存坏了）会抛错：不能悄悄换一把，旧库就打不开了。
    读和生成在一把跨标签页的锁里做：第一次用时两个标签页一起打开，不然各生成一把，后写的盖掉先写的，用先写那把建的库就再也打不开了 */
export async function getDbKey(
  os: Pick<HealthOs, "scratch" | "box">,
  locks: KeyLocks | undefined = defaultLocks(),
  hasDb?: () => Promise<boolean>,
): Promise<string> {
  const make = async (): Promise<string> => {
    const sealed = await os.scratch.get(K_DBKEY);
    if (typeof sealed === "string") {
      const v = (await os.box.open(sealed)) as { k?: unknown };
      if (typeof v?.k === "string" && /^[0-9a-f]{64}$/.test(v.k)) return v.k;
      throw new Error("dbkey");
    }
    if (hasDb && (await hasDb())) throw new Error("dbkey lost: a database is there and no key for it");
    const k = toHex(crypto.getRandomValues(new Uint8Array(32)));
    await os.scratch.set(K_DBKEY, await os.box.seal({ k }));
    return k;
  };
  return locks ? locks.request("health:dbkey", make) : make();
}

/** Whether this page can really open OPFS: Safari private browsing has getDirectory but rejects it */
export async function opfsUsable(storage: Pick<StorageManager, "getDirectory"> | undefined): Promise<boolean> {
  if (typeof storage?.getDirectory !== "function") return false;
  try {
    await storage.getDirectory();
    return true;
  } catch {
    return false;
  }
}

/** pol: whether OPFS holds a database in this directory: opfs-sahpool keeps each file in a slot under .opaque/, a 4096
    byte header and then the file; an empty slot is the header alone */
export async function opfsHasDb(dir: string): Promise<boolean> {
  const getDir = typeof navigator !== "undefined" ? navigator.storage?.getDirectory : undefined;
  if (typeof getDir !== "function") return false;
  try {
    let d = await getDir.call(navigator.storage);
    for (const part of [...dir.split("/"), ".opaque"]) d = await d.getDirectoryHandle(part);
    for await (const h of d.values()) if (h.kind === "file" && (await (h as FileSystemFileHandle).getFile()).size > 4096) return true;
  } catch {}
  return false;
}

/** 草稿区里有没有库密钥（不生成，不解封）：首页判断「这台设备上有没有开过库」 */
export const hasDbKey = async (os: Pick<HealthOs, "scratch">): Promise<boolean> => typeof (await os.scratch.get(K_DBKEY)) === "string";
