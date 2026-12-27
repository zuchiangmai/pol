import { b64u } from "@pol/health-kit/account";
import type { Scratch } from "../lib/account.ts";

export interface LinkEntry {
  readonly id: string;
  readonly dir: "gave" | "got";
  readonly at: number;
  readonly check: string;
}
type State = Record<string, LinkEntry[]>;

export type Listed = { ok: true; entries: LinkEntry[] } | { ok: false };

export interface LinkLog {
  list(account: string): Promise<Listed>;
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
  added?: () => void;
}): LinkLog {
  const random = d.random ?? ((n: number) => crypto.getRandomValues(new Uint8Array(n)));
  const now = d.now ?? (() => Date.now());

  const read = async (): Promise<State | null> => {
    const raw = await d.scratch.get(K);
    if (raw == null) return {};
    try {
      const v: unknown = await d.box.open(raw);
      if (!v || typeof v !== "object" || Array.isArray(v)) return null;
      const out: State = {};
      for (const [account, list] of Object.entries(v as Record<string, unknown>))
        if (Array.isArray(list)) out[account] = list.filter(isEntry);
      return out;
    } catch {
      return null;
    }
  };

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
        d.added?.();
      });
      chain = run.catch(() => undefined);
      return run;
    },
  };
}
