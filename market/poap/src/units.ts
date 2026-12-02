import {
  type CityView,
  calendarOf,
  EMPTY_PATHS,
  entriesOf,
  eventRecordsOf,
  type Happening,
  type HeldRecord,
  type Item,
  isReading,
  latest,
  type Paths,
  type RecordType,
  retractPath,
  type Unit,
  uncheckedOf,
  v02ArchiveOf,
} from "@pol/app-kit";
import { type ClaimBody, Claims, type DropBody, Drops, type GrantBody, Grants } from "./records.ts";

/** What the POAP unit holds: the parsed drops, claims and grants, and folds of the city's events over a city view. */
export interface PoapSlice {
  readonly drops: readonly Item<DropBody>[];
  readonly claims: readonly Item<ClaimBody>[];
  readonly grants: readonly Item<GrantBody>[];
  readonly events: (city: CityView) => readonly Happening[];
  readonly unchecked: (city: CityView) => ReadonlyMap<string, ReadonlySet<string>>;
}

const OWN_RELEVANT = new Set(["poap/drop", "poap/claim", "poap/grant"]);
const EXTRA_RELEVANT = new Set(["sola/auto", "v02/link"]);

function isRelevant(type: string, includeEvents: boolean): boolean {
  if (OWN_RELEVANT.has(type)) return true;
  if (!includeEvents) return false;
  return EXTRA_RELEVANT.has(type) || type.startsWith("ev/");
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

/** Pure order-invariant fold unit for POAP drops, claims, grants, and optional standalone linked events. */
export function poapUnit(city: string, includeEvents = true): Unit<Paths<HeldRecord>, PoapSlice> {
  return {
    key: "poap.records",
    reads: [
      { to: city, type: "poap/drop" },
      { to: city, type: "poap/claim" },
      { to: city, type: "poap/grant" },
      ...(includeEvents
        ? [
            { to: city, type: "ev/*" },
            { to: city, type: "sola/auto" },
            { to: city, by: city, type: "v02/link" },
            { to: city, by: city, type: "ev/*" },
          ]
        : []),
    ],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, record, draft) {
      if (record.header.to !== city || !isRelevant(record.header.type, includeEvents)) return state;
      return latest(state, record, (r) => r, draft);
    },
    retract: retractPath,
    view(state): PoapSlice {
      const all = entriesOf(state).map((e) => e.value);
      if (!includeEvents) {
        return {
          drops: parseList(all, Drops, city),
          claims: parseList(all, Claims, city),
          grants: parseList(all, Grants, city),
          events: () => [],
          unchecked: () => new Map(),
        };
      }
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
      const eventRecords = eventRecordsOf(all, city, v02);
      return {
        drops: parseList(all, Drops, city),
        claims: parseList(all, Claims, city),
        grants: parseList(all, Grants, city),
        events: (view: CityView) => calendarOf(view, eventRecords),
        unchecked: (view: CityView) => uncheckedOf(view, eventRecords),
      };
    },
  };
}
