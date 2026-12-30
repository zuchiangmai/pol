import { useCallback, useEffect, useRef, useState } from "react";
import type { Deps } from "../deps.ts";
import { reachOf } from "../lib/calm.ts";
import type { RoomPastStay, RoomReading, RoomSeries } from "../lib/health/db/room.ts";
import { DAY_MS, HOUR_MS } from "../lib/health/time.ts";
import { useOnce } from "../once.ts";
import { useLive } from "../parts.tsx";
import { zoneOf } from "./room-chart.tsx";
import type { RoomStay } from "./room-flow.ts";

export type Side = "left" | "right";

export const ROOM_PULL_MS = 15 * 60_000;

export const open = (s: RoomStay, now: number): boolean => s.to === null && s.until > now;
const lastStay = (all: readonly RoomStay[]): RoomStay | null =>
  all.find((s) => open(s, Date.now())) ?? [...all].sort((a, b) => b.from - a.from)[0] ?? null;

export interface RoomView {
  loaded: boolean;
  read: "ok" | "failed" | null;
  missed: boolean;
  stays: RoomStay[];
  moves: RoomStay[];
  shown: RoomStay | null;
  readings: RoomReading[];
  first: Side[];
  setFirst(room: string, side: Side, first: boolean): Promise<void>;
  syncing: boolean;
  sync(): Promise<void>;
  reload(): Promise<void>;
}

export function useRoom(deps: Deps, ready: boolean, changed: () => void, auto = true): RoomView {
  const [stays, setStays] = useState<RoomStay[]>([]);
  const [moves, setMoves] = useState<RoomStay[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [read, setRead] = useState<RoomView["read"]>(null);
  const [missed, setMissed] = useState(false);
  const [readings, setReadings] = useState<RoomReading[]>([]);
  const [first, setFirstSides] = useState<Side[]>([]);
  const [syncing, setSyncing] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const known = useRef<RoomStay[]>([]);
  const reload = useCallback(async () => {
    const all = await deps.room.stays().catch(() => known.current);
    const moved = await deps.room.moves().catch((): RoomStay[] => []);
    const cur = lastStay(all);
    const got = cur && ready ? await deps.db.rpc.roomLatest({ room: cur.room }).catch(() => null) : [];
    const fs = cur && ready ? await deps.db.rpc.roomFirst({ room: cur.room }).catch((): Side[] => []) : [];
    if (!live.current) return;
    known.current = all;
    setStays(all);
    setMoves(moved);
    setLoaded(true);
    setRead(ready ? (got ? "ok" : "failed") : null);
    setMissed(!!cur && deps.room.missed(cur.stay));
    setReadings((kept) => (got ?? kept).filter((r) => r.at >= (cur?.from ?? 0)));
    setFirstSides(fs);
  }, [deps, ready]);
  const sync = useCallback(async () => {
    if (!ready) return;
    setSyncing(true);
    try {
      const r = await deps.room.sync().catch(() => null);
      if (r?.ok && r.written) changed();
    } finally {
      await reload();
      if (live.current) setSyncing(false);
    }
  }, [deps, ready, changed, reload]);
  const tick = useLive().useRooms((n) => n);
  const seen = useRef(tick);
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(() => {
    void reload();
  }, [reload]);
  useEffect(() => {
    if (tick === seen.current) return;
    seen.current = tick;
    const timer = setTimeout(() => void latest.current(), 300);
    return () => clearTimeout(timer);
  }, [tick]);
  useEffect(() => {
    if (!ready || !auto) return;
    const { visible, onVisible } = reachOf(deps);
    const ask = async (again: boolean) => {
      if (visible() && (await deps.room.due(again).catch(() => true))) await sync();
    };
    void ask(false);
    const timer = setInterval(() => void ask(true), ROOM_PULL_MS);
    const off = onVisible(() => void ask(false));
    return () => {
      clearInterval(timer);
      off();
    };
  }, [ready, auto, deps, sync]);
  const setFirst = useCallback(
    async (room: string, side: Side, on: boolean) => {
      const stamp = await deps.sync.stamp();
      await deps.db.rpc.setRoomFirst({ room, side, first: on, ...stamp });
      changed();
      await reload();
    },
    [deps, changed, reload],
  );
  return { loaded, read, missed, stays, moves, shown: lastStay(stays), readings, first, setFirst, syncing, sync, reload };
}

export function useSeries(
  deps: Deps,
  room: string | null,
  from: number,
  to: number,
  size: number,
  key: unknown,
  heard?: number | null,
): { series: RoomSeries[] | null; failed: boolean; retry: () => void } {
  const ready = useLive().useDb((x) => x.state === "ready");
  const [again, setAgain] = useState(0);
  const [failed, setFailed] = useState(false);
  const [got, setGot] = useState<{ room: string; from: number; size: number; series: RoomSeries[] } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` changes when new readings arrive, to ask again
  useEffect(() => {
    setFailed(false);
    if (!room || to <= from) {
      setGot(null);
      return;
    }
    if (!ready) return;
    let live = true;
    void deps.db.rpc.roomSeries({ room, from, to, size, ...(heard == null ? {} : { heard: { [room]: heard } }) }).then(
      (r) => {
        if (!live) return;
        setGot({ room, from, size, series: r });
        setFailed(false);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [deps, room, from, to, size, key, heard, ready, again]);
  const same = got && got.room === room && got.size === size && Math.abs(got.from - from) <= size;
  return { series: same ? got.series : null, failed, retry: () => setAgain((n) => n + 1) };
}

export const sizeFor = (span: number): number =>
  span <= 30 * HOUR_MS
    ? 10 * 60_000
    : span <= 3 * DAY_MS
      ? 30 * 60_000
      : span <= 8 * DAY_MS
        ? HOUR_MS
        : span <= 16 * DAY_MS
          ? 3 * HOUR_MS
          : 6 * HOUR_MS;

export const quantize = (ms: number): number => Math.floor(ms / 60_000) * 60_000;

export const zoneFor = (stay: Pick<RoomStay, "tz"> | null | undefined, series: RoomSeries[] | null): string | undefined => {
  const tz = series?.[0]?.tz_min;
  return stay?.tz ?? (tz === undefined ? undefined : zoneOf(tz));
};

export const bucketsOf = (series: RoomSeries[] | null, code: string, side: "left" | "right" | null = null) =>
  series?.find((s) => s.code === code && s.side === side)?.buckets ?? [];

export type RoomSpan = Pick<RoomStay, "room" | "from" | "to"> & { tz: string | null; winTo?: number | null };

export function liveStayOf(stays: readonly RoomStay[], now: number): RoomStay | null {
  return stays.find((x) => open(x, now)) ?? null;
}

export function useStayList(deps: Deps, ready: boolean, key: string): { stays: RoomPastStay[] | null; failed: boolean; retry: () => void } {
  const [stays, setStays] = useState<RoomPastStay[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const retry = useCallback(() => setTick((n) => n + 1), []);
  const once = useOnce(deps.db);
  useEffect(() => {
    if (!ready) return;
    const read = once(`${key} ${tick}`);
    if (!read) return;
    let live = true;
    void deps.db.rpc.roomStays().then(
      (r) => {
        if (!live) return;
        read();
        setStays(r);
        setFailed(false);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [deps, ready, key, tick, once]);
  return { stays, failed, retry };
}

export const usePastStays = (deps: Deps, ready: boolean, key: string): RoomPastStay[] | null => useStayList(deps, ready, key).stays;
