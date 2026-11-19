// What 在地传输 hands to its view (V0.2's local, packages/ui/src/views/local):
// the history of what was sent and received, kept on this device only with
// ctx.data (never signed, never sent): who, when, which way, a file's name,
// type and size, a text's words. A file's bytes are not kept: they stay with
// the page that received them, as in V0.2. The nearby transport is the
// kernel's 同网 (ctx.near, optional): `open` opens it as V0.2's local did,
// near.open("take", { topic: "local", … }), and throws when the device has none.

import { type AppContext, local, notYet, s } from "@pol/app-kit";
import { LOCAL_KEEP, LOCAL_TEXT_MAX, type LocalApi, type LocalEntry, type LocalSession } from "@pol/app-kit/views/local";

type Ctx = AppContext<"clock" | "data" | "random", "near">;

const Entry = s.object({
  id: s.string(40),
  dir: s.string(3),
  at: s.int(),
  who: s.string(512),
  name: s.string(200),
  kind: s.string(4),
  file: s.string(200),
  type: s.string(200),
  size: s.int(),
  text: s.string(LOCAL_TEXT_MAX),
  via: s.string(40),
});
export const History = local("local/history", s.object({ list: s.array(Entry, LOCAL_KEEP) }));
const ALL = "all";

const str = (value: unknown, max: number): string => (typeof value === "string" ? value.slice(0, max) : "");

/** The entry in `value`, when it is one; over-long fields are cut to what is kept. */
export function entryOf(value: unknown): LocalEntry | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  if (v.dir !== "in" && v.dir !== "out") return undefined;
  if (v.kind !== "file" && v.kind !== "text") return undefined;
  if (typeof v.id !== "string" || v.id === "" || v.id.length > 40) return undefined;
  if (typeof v.at !== "number" || !Number.isSafeInteger(v.at)) return undefined;
  if (typeof v.size !== "number" || !Number.isSafeInteger(v.size) || v.size < 0) return undefined;
  if (typeof v.who !== "string" || v.who === "") return undefined;
  return {
    id: v.id,
    dir: v.dir,
    at: v.at,
    who: str(v.who, 512),
    name: str(v.name, 200),
    kind: v.kind,
    file: v.kind === "file" ? str(v.file, 200) : "",
    type: v.kind === "file" ? str(v.type, 200) : "",
    size: v.size,
    text: v.kind === "text" ? str(v.text, LOCAL_TEXT_MAX) : "",
    via: str(v.via, 40),
  };
}

const hex = (bytes: Uint8Array): string => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

export function historyOf(ctx: Ctx): LocalApi {
  const listeners = new Set<() => void>();
  let list: readonly LocalEntry[] = [];

  const say = (): void => {
    for (const listener of [...listeners]) listener();
  };

  // Read once, then changed only here, one change at a time.
  let queue: Promise<unknown> = (async () => {
    const kept = await History.list(ctx.data);
    const found = kept.find((item) => item.key === ALL);
    list = (found?.value.list ?? []).map(entryOf).filter((e): e is LocalEntry => e !== undefined);
    say();
  })().catch(() => undefined);
  const turn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work);
    queue = next.catch(() => undefined);
    return next;
  };

  ctx.effect(() => () => listeners.clear(), "local.history");

  return {
    history: () => list,
    note: (given) =>
      turn(async () => {
        const entry = entryOf({ ...given, id: hex(ctx.random.bytes(8)), at: ctx.clock.now() });
        if (entry === undefined) throw new Error("not a thing sent or received");
        const next = [entry, ...list].slice(0, LOCAL_KEEP);
        await History.put(ctx.data, ALL, { list: next });
        list = next;
        say();
        return entry;
      }),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    open: async (how) => {
      // Read when the page opens: the device may have 同网 now and not before.
      const near = ctx.near;
      if (!near) {
        throw notYet(
          "a nearby transport (finding devices nearby, an end-to-end encrypted channel, sending bytes) is not given to apps yet",
        );
      }
      const session = await near.open("take", {
        topic: how.topic,
        onPeers: (peers) => how.onPeers(peers.map((p) => ({ who: p.who, name: p.name, endpoint: p.endpoint, how: p.how }))),
        onGot: (got) => how.onGot({ who: got.who, name: got.name, data: got.data, via: got.via }),
      });
      const open: LocalSession = {
        place: (where) => session.place({ code: where.code, cell: where.cell }),
        send: (endpoint, data) => session.send(endpoint, data),
        close: () => void session.close(),
      };
      return open;
    },
  };
}
