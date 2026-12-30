import { type Link, type LinkCode, type LinkStatus, Stop } from "../lib/health/cloud/link.ts";

export interface CanteenView {
  status: LinkStatus | null;
  busy: boolean;
  fail: LinkCode | null;
}

export interface Canteen {
  view(): CanteenView;
  subscribe(fn: () => void): () => void;
  load(): Promise<void>;
  start(): Promise<void>;
  finish(q: URLSearchParams): Promise<boolean>;
  sync(force?: boolean): Promise<boolean>;
  accept(): Promise<boolean>;
  stop(erase?: () => Promise<void>): Promise<boolean>;
}

const codeOf = (e: unknown): LinkCode => (e instanceof Stop ? e.code : "server");

export function createCanteen(link: Link, client: string, leave: (url: string) => void): Canteen {
  let now: CanteenView = { status: null, busy: false, fail: null };
  let due = false;
  const heard = new Set<() => void>();
  const set = (v: Partial<CanteenView>) => {
    now = { ...now, ...v };
    for (const f of heard) f();
  };
  const read = async (v: Partial<CanteenView> = {}) => {
    const status = await link.status().catch((): LinkStatus => ({ state: "none" }));
    set({ ...v, status });
  };
  const api: Canteen = {
    view: () => now,
    subscribe(fn) {
      heard.add(fn);
      return () => heard.delete(fn);
    },
    load: () => read(),
    async start() {
      set({ fail: null });
      try {
        leave(await link.begin(client, ""));
      } catch (e) {
        set({ fail: codeOf(e) });
      }
    },
    async finish(q) {
      set({ busy: true, fail: null });
      let fail: LinkCode | null = null;
      try {
        const r = await link.complete(q);
        if (!r.ok) fail = r.code;
      } catch (e) {
        fail = codeOf(e);
      }
      due ||= fail === null;
      await read({ busy: false, fail });
      return fail === null;
    },
    async sync(force = false) {
      const all = force || due;
      const state = now.status?.state ?? (await link.status().catch(() => null))?.state;
      if (state !== "connected") {
        await read();
        return false;
      }
      if (all || !now.status?.lastSync) set({ busy: true });
      let fail: LinkCode | null = null;
      let wrote = false;
      try {
        const r = await link.sync({ force: all });
        if (r.ok) {
          due = false;
          wrote = "written" in r && r.written > 0;
        } else fail = r.code;
      } catch (e) {
        fail = codeOf(e);
      }
      await read({ busy: false, fail: fail === "held" || fail === "reauth" || fail === "none" ? null : fail });
      return wrote;
    },
    async accept() {
      await link.accept();
      await read({ fail: null });
      return api.sync(true);
    },
    async stop(erase) {
      set({ busy: true, fail: null });
      let fail: LinkCode | null = null;
      try {
        await link.disconnect(erase ? { all: true, after: erase } : {});
        due = false;
      } catch (e) {
        fail = codeOf(e);
      }
      await read({ busy: false, fail });
      return fail === null;
    },
  };
  return api;
}
