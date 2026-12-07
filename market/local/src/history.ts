import { type AppContext, cell, local, notYet, type Source, s } from "@pol/app-kit";
import { localCommands } from "./commands.ts";
import { type Head, pack, unpack } from "./frame.ts";
import {
  LOCAL_KEEP,
  LOCAL_TEXT_MAX,
  type LocalEntry,
  type LocalModel,
  type LocalNearbyState,
  type LocalPeer,
  type LocalSpot,
} from "./model.ts";

interface LocalArrival {
  readonly who: string;
  readonly name: string;
  readonly data: Uint8Array;
  readonly via: string;
}

interface LocalOpen {
  readonly topic: string;
  onPeers(peers: readonly LocalPeer[]): void;
  onGot(got: LocalArrival): void;
}

interface LocalSession {
  place(where: { readonly code: string; readonly cell: string }): Promise<void>;
  send(endpoint: string, data: Uint8Array): Promise<string>;
  close(): void;
}

type Ctx = AppContext<"city" | "clock" | "data" | "random", "near">;

const SAID_MS = 5000;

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
const History = local("local/history", s.object({ list: s.array(Entry, LOCAL_KEEP) }));
const ALL = "all";

const OFF: LocalNearbyState = Object.freeze({
  state: "opening",
  peers: [],
  busy: {},
  code: "",
  spot: "",
  receivedIds: [],
});

const str = (value: unknown, max: number): string => (typeof value === "string" ? value.slice(0, max) : "");

const without = (record: Readonly<Record<string, string>>, key: string): Readonly<Record<string, string>> => {
  const { [key]: _, ...rest } = record;
  return rest;
};

function entryOf(value: unknown): LocalEntry | undefined {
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

export function historyOf(ctx: Ctx): LocalModel {
  const history = cell<readonly LocalEntry[]>([]);
  const now = cell<LocalNearbyState>(OFF);

  let queue: Promise<unknown> = (async () => {
    const kept = await History.list(ctx.data);
    const found = kept.find((item) => item.key === ALL);
    const list = (found?.value.list ?? []).map(entryOf).filter((e): e is LocalEntry => e !== undefined);
    if (list.length > 0) history.set(list);
  })().catch(() => undefined);

  const turn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work);
    queue = next.catch(() => undefined);
    return next;
  };

  const note = (given: Omit<LocalEntry, "id" | "at">): Promise<LocalEntry> =>
    turn(async () => {
      const entry = entryOf({ ...given, id: hex(ctx.random.bytes(8)), at: ctx.clock.now() });
      if (entry === undefined) throw new Error("not a thing sent or received");
      const next = [entry, ...history.getSnapshot()].slice(0, LOCAL_KEEP);
      await History.put(ctx.data, ALL, { list: next });
      history.set(next);
      return entry;
    });

  const openRaw = async (how: LocalOpen): Promise<LocalSession> => {
    const near = ctx.near;
    if (!near) {
      throw notYet("a nearby transport (finding devices nearby, an end-to-end encrypted channel, sending bytes) is not given to apps yet");
    }
    const session = await near.open("take", {
      topic: how.topic,
      onPeers: (peers) => how.onPeers(peers.map((p) => ({ who: p.who, name: p.name, endpoint: p.endpoint, how: p.how }))),
      onGot: (got) => how.onGot({ who: got.who, name: got.name, data: got.data, via: got.via }),
    });
    return {
      place: (where) => session.place({ code: where.code, cell: where.cell }),
      send: (endpoint, data) => session.send(endpoint, data),
      close: () => void session.close(),
    };
  };

  const change = (part: Partial<LocalNearbyState>): void => {
    const was = now.getSnapshot();
    if ((Object.keys(part) as (keyof LocalNearbyState)[]).every((key) => Object.is(was[key], part[key]))) return;
    now.set({ ...was, ...part });
  };

  let watchers = 0;
  let dead = false;
  let hold = 0;
  let session: LocalSession | undefined;
  let opening: Promise<LocalSession> | undefined;
  let where = "";
  const bodies = new Map<string, Uint8Array>();

  const pushPlace = async (): Promise<void> => {
    const { code } = now.getSnapshot();
    const cellStr = code ? where : "";
    await session?.place({ code, cell: cellStr }).catch(() => undefined);
  };

  const takeArrival = (got: LocalArrival, mine: number): void => {
    let framed: ReturnType<typeof unpack>;
    try {
      framed = unpack(got.data);
    } catch {
      return;
    }
    const { head, body } = framed;
    const type = String(head.type || "");
    const item = {
      dir: "in",
      who: got.who,
      name: got.name,
      via: got.via,
      kind: head.kind,
      file: String(head.name || "").slice(0, 200),
      type,
      size: body.length,
      text: head.kind === "text" ? new TextDecoder().decode(body) : "",
    } as const;
    void note(item).then(
      (kept) => {
        if (mine !== hold) return;
        bodies.set(kept.id, body);
        change({ receivedIds: [...now.getSnapshot().receivedIds, kept.id] });
      },
      (err: unknown) => {
        console.error(err);
      },
    );
  };

  const startSession = (requireIdentity: boolean): Promise<LocalSession | undefined> => {
    if (dead) return Promise.resolve(undefined);
    if (session) return Promise.resolve(session);
    if (requireIdentity && !ctx.city.now().me) return Promise.resolve(undefined);
    if (opening) return opening;
    const mine = hold;
    const pending = openRaw({
      topic: "local",
      onPeers: (peers) => {
        if (mine === hold) change({ peers });
      },
      onGot: (got) => {
        if (mine === hold) takeArrival(got, mine);
      },
    });
    opening = pending;
    return pending.then(
      (opened) => {
        if (opening === pending) opening = undefined;
        if (mine !== hold || dead) {
          opened.close();
          if (watchers > 0 && !dead) void startSession(true);
          return undefined;
        }
        session = opened;
        change({ state: "open" });
        void pushPlace();
        return opened;
      },
      (err: unknown) => {
        if (opening === pending) opening = undefined;
        const crowded = typeof err === "object" && err !== null && (err as { word?: unknown }).word === "crowded";
        if (mine === hold) change({ state: crowded ? "crowded" : "none" });
        else if (watchers > 0 && !dead) void startSession(true);
        throw err;
      },
    );
  };

  const stopSession = (): void => {
    hold += 1;
    session?.close();
    session = undefined;
    opening = undefined;
    where = "";
    bodies.clear();
    now.set(OFF);
  };

  ctx.effect(() => {
    const offCity = ctx.city.source.subscribe(() => {
      if (watchers > 0 && !session && !opening && ctx.city.now().me) {
        void startSession(true).catch((err: unknown) => console.warn(err));
      }
    });
    return () => {
      offCity();
      dead = true;
      stopSession();
    };
  }, "local.session");

  const nearby: Source<LocalNearbyState> = {
    getSnapshot: now.getSnapshot,
    subscribe(listener) {
      const off = now.subscribe(listener);
      watchers += 1;
      if (watchers === 1) void startSession(true).catch((err: unknown) => console.warn(err));
      let on = true;
      return () => {
        if (!on) return;
        on = false;
        off();
        watchers -= 1;
        if (watchers === 0) stopSession();
      };
    },
  };

  const clearBusyLater = (endpoint: string, mine: number, sentAt: number): void => {
    const pause = ctx.clock.pause;
    if (!pause) return;
    void (async () => {
      for (let i = 0; i < 5; i++) {
        await pause(1000);
        if (mine !== hold || dead) return;
      }
      if (ctx.clock.now() - sentAt >= SAID_MS) {
        change({ busy: without(now.getSnapshot().busy, endpoint) });
      }
    })();
  };

  const commands = localCommands({
    available: () => Boolean(ctx.near),
    readNearby: () => now.getSnapshot(),
    async readHistory() {
      await queue;
      return history.getSnapshot();
    },
    bodyOf: (id) => bodies.get(id),
    async openSession(input) {
      if (input.code !== undefined) change({ code: input.code });
      if (input.cell !== undefined) where = input.cell;
      await startSession(false);
      await pushPlace();
      const snap = now.getSnapshot();
      return {
        state: snap.state,
        code: snap.code,
        cell: snap.code ? where : "",
        peers: snap.peers,
      };
    },
    closeSession: stopSession,
    async setPlace(input) {
      const prev = now.getSnapshot();
      const nextCode = input.code !== undefined ? input.code : prev.code;
      if (nextCode === "") {
        where = "";
      } else if (input.cell !== undefined) {
        where = input.cell;
      }
      const nextSpot: LocalSpot = nextCode === "" ? "" : input.spot !== undefined ? input.spot : prev.spot;
      change({ code: nextCode, spot: nextSpot });
      await pushPlace();
      return {
        code: nextCode,
        cell: nextCode ? where : "",
        spot: nextSpot,
      };
    },
    async sendFramed(req) {
      const active = session;
      if (!active) throw Object.assign(new Error("nearby session is closed"), { code: "closed" });
      const mine = hold;
      const head: Head = req.kind === "file" ? { kind: "file", name: req.name ?? "file", type: req.mime ?? "" } : { kind: "text" };
      change({ busy: { ...now.getSnapshot().busy, [req.endpoint]: "sending" } });
      const peer = now.getSnapshot().peers.find((p) => p.endpoint === req.endpoint);
      try {
        const via = await active.send(req.endpoint, pack(head, req.data));
        if (mine === hold) {
          change({ busy: { ...now.getSnapshot().busy, [req.endpoint]: via } });
          clearBusyLater(req.endpoint, mine, ctx.clock.now());
        }
        let notedId: string | undefined;
        if (peer) {
          const isFile = req.kind === "file";
          const kept = await note({
            dir: "out",
            who: peer.who,
            name: peer.name,
            via,
            kind: req.kind,
            file: isFile ? String(req.name ?? "") : "",
            type: isFile ? String(req.mime ?? "") : "",
            size: req.data.byteLength,
            text: isFile ? "" : new TextDecoder().decode(req.data),
          }).catch((err: unknown) => {
            console.error(err);
            return undefined;
          });
          notedId = kept?.id;
        }
        return {
          ...(notedId !== undefined ? { id: notedId } : {}),
          via,
          kind: req.kind,
          size: req.data.byteLength,
          endpoint: req.endpoint,
          ...(peer ? { who: peer.who, name: peer.name } : {}),
        };
      } catch (err) {
        if (mine === hold) change({ busy: without(now.getSnapshot().busy, req.endpoint) });
        throw err;
      }
    },
  });

  return {
    sources: { history, nearby },
    commands,
  };
}
