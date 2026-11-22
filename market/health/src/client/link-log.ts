/* 连接记录（方案 A，负责人 2026-11-22 定：只列表，不改名，不移除）：这台设备参与过的每一次连接（后端协议 3.5），
   只记在这台上。后端和别的设备都不知道有哪些设备持有这个账户，所以这里只能列出「这台交出过、接收过」，
   对方后来确认没有、清了数据没有，这台不知道；界面照这样说（link-records.tsx）。
   整份记录用 box 封成一个值，放在本人分区草稿区的 `links` 下：账户号只在封好的内容里，不在键名里。
   账户被换掉以后，旧账户的记录仍封在这里，不显示也删不掉（有意如此：换回来时又看得到）。 */

import { b64u } from "@pol/app-kit/health-account";
import type { Scratch } from "./lib/account.ts";

export interface LinkEntry {
  readonly id: string;
  /** gave: this device handed the account to the relay; got: this device received it and kept it */
  readonly dir: "gave" | "got";
  readonly at: number;
  /** The check code both sides showed ("1234 5678") */
  readonly check: string;
}
type State = Record<string, LinkEntry[]>;

export type Listed = { ok: true; entries: LinkEntry[] } | { ok: false };

export interface LinkLog {
  /** This account's entries, newest first; `ok: false` when the stored value can't be opened */
  list(account: string): Promise<Listed>;
  /** Throws when the stored value can't be opened, leaving it as it is */
  add(account: string, e: { dir: "gave" | "got"; check: string }): Promise<void>;
}

const K = "links";

const isEntry = (v: unknown): v is LinkEntry => {
  const e = v as Partial<LinkEntry> | null;
  return (
    !!e && typeof e.id === "string" && (e.dir === "gave" || e.dir === "got") && typeof e.at === "number" && typeof e.check === "string"
  );
};

export function createLinkLog(d: {
  scratch: Scratch;
  box: { seal(v: unknown): Promise<unknown>; open(b: unknown): Promise<unknown> };
  random?: (n: number) => Uint8Array;
  now?: () => number;
}): LinkLog {
  const random = d.random ?? ((n: number) => crypto.getRandomValues(new Uint8Array(n)));
  const now = d.now ?? (() => Date.now());

  /** null: there is a value and it can't be opened */
  const read = async (): Promise<State | null> => {
    const raw = await d.scratch.get(K);
    if (raw == null) return {};
    try {
      const v = (await d.box.open(raw)) as unknown;
      if (!v || typeof v !== "object" || Array.isArray(v)) return null;
      const out: State = {};
      for (const [account, list] of Object.entries(v as Record<string, unknown>))
        if (Array.isArray(list)) out[account] = list.filter(isEntry);
      return out;
    } catch {
      return null;
    }
  };

  /* One write after another, each reading again first. Two tabs writing at the same moment can still lose one
     entry; links are rare, so that is accepted. */
  let chain: Promise<unknown> = Promise.resolve();

  return {
    async list(account) {
      const s = await read();
      if (!s) return { ok: false };
      return { ok: true, entries: [...(s[account] ?? [])].sort((a, b) => b.at - a.at) };
    },
    add(account, e) {
      const run = chain.then(async () => {
        const s = await read();
        if (!s) throw new Error("links unreadable");
        const entry: LinkEntry = { id: b64u(random(8)), dir: e.dir, at: now(), check: e.check };
        await d.scratch.set(K, await d.box.seal({ ...s, [account]: [...(s[account] ?? []), entry] }));
      });
      chain = run.catch(() => undefined);
      return run;
    },
  };
}
