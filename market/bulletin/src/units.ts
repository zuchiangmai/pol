// Pure projection unit for 布告栏 (bulletin): folds notice/post, ev/*, city/role,
// sola/auto, and city V0.2 readings into an order-invariant slice of records.

import {
  type CityView,
  calendar,
  Edits,
  EMPTY_PATHS,
  Events,
  entriesOf,
  type Happening,
  type HeldRecord,
  HostLists,
  IntakeGrants,
  type Item,
  isReading,
  Joins,
  latest,
  type Paths,
  type RecordType,
  Reviews,
  retractPath,
  Seen,
  Trash,
  type Unit,
  v02ArchiveOf,
} from "@pol/app-kit";
import type { NoticeBody } from "./board.ts";

export interface BulletinSlice {
  readonly notices: readonly Item<NoticeBody>[];
  readonly events: (city: CityView) => readonly Happening[];
  readonly admittedAt: ReadonlyMap<string, number>;
}

const RELEVANT = new Set(["notice/post", "city/role", "sola/auto", "v02/link"]);

function isRelevant(type: string): boolean {
  return RELEVANT.has(type) || type.startsWith("ev/");
}

function parseList<T>(held: readonly HeldRecord[], kind: RecordType<T>, city: string): Item<T>[] {
  const out: Item<T>[] = [];
  for (const h of held) {
    if (isReading({ by: h.header.by, body: h.body }, city)) continue;
    const item = kind.parse(h);
    if (item) out.push(item);
  }
  return out;
}

/** Pure order-invariant fold unit for bulletin's city records. */
export function bulletinUnit(city: string, Notices: RecordType<NoticeBody>): Unit<Paths<HeldRecord>, BulletinSlice> {
  return {
    key: "bulletin.records",
    reads: [
      { to: city, type: "notice/post" },
      { to: city, type: "ev/*" },
      { to: city, type: "city/role" },
      { to: city, type: "sola/auto" },
      { to: city, by: city, type: "v02/link" },
      { to: city, by: city, type: "notice/post" },
      { to: city, by: city, type: "ev/*" },
    ],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, record) {
      if (record.header.to !== city || !isRelevant(record.header.type)) return state;
      return latest(state, record, (r) => r);
    },
    retract: retractPath,
    view(state): BulletinSlice {
      const all = entriesOf(state).map((e) => e.value);
      const v02Held = all.filter(
        (h) => h.header.by === city && (h.header.type === "v02/link" || isReading({ by: h.header.by, body: h.body }, city)),
      );
      const realByType = new Map<
        string,
        { readonly by: string; readonly key: string; readonly body: Readonly<Record<string, unknown>> | undefined }[]
      >();
      for (const h of all) {
        if (isReading({ by: h.header.by, body: h.body }, city)) continue;
        const list = realByType.get(h.header.type) ?? [];
        list.push({ by: h.header.by, key: h.header.key, body: h.body });
        realByType.set(h.header.type, list);
      }
      const v02 = v02ArchiveOf(v02Held, realByType, city);

      const realNotices = parseList(all, Notices, city);
      const notices = v02.with(Notices, realNotices);

      const eventsList = parseList(all, Events, city);
      const joinsList = parseList(all, Joins, city);
      const seenList = parseList(all, Seen, city);
      const reviewsList = parseList(all, Reviews, city);
      const editsList = parseList(all, Edits, city);
      const hostsList = parseList(all, HostLists, city);
      const trashList = parseList(all, Trash, city);
      const grantsList = parseList(all, IntakeGrants, city);

      const admittedAt = new Map<string, number>();
      for (const held of all) {
        if (held.header.type !== "city/role") continue;
        const body = (held.body ?? {}) as { who?: unknown; kind?: unknown; ok?: unknown };
        const who = typeof body.who === "string" ? body.who : undefined;
        if (who === undefined || body.kind !== "resident" || body.ok !== true || held.header.by === who) continue;
        const at = Number(held.header.at);
        const had = admittedAt.get(who);
        if (had === undefined || at < had) admittedAt.set(who, at);
      }

      return {
        notices,
        admittedAt,
        events: (view: CityView) =>
          calendar(view, v02.with(Events, eventsList), v02.with(Joins, joinsList), seenList, reviewsList, {
            edits: editsList,
            hosts: v02.with(HostLists, hostsList),
            trash: trashList,
            links: v02.links,
            listedBefore: (event) => v02.listedBefore(event),
            grants: grantsList,
          }),
      };
    },
  };
}
