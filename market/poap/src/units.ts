import {
  byKey,
  type CityView,
  calendarOf,
  capabilitiesFromHeld,
  EMPTY_PATHS,
  type EventCapabilityMap,
  type EventRecords,
  entriesOf,
  eventRecordsOf,
  type Happening,
  type HeldRecord,
  hostAt,
  hostsOf,
  type Item,
  isReading,
  latest,
  type Paths,
  type RecordType,
  ref,
  retractPath,
  reviewersOf,
  seenByEvent,
  type Unit,
  v02ArchiveOf,
} from "@pol/app-kit";
import { type ClaimBody, Claims, type DropBody, Drops, type GrantBody, Grants } from "./records.ts";

/** What the POAP unit holds: the parsed drops, claims and grants, and folds of the city's events over a city view. */
export interface PoapSlice {
  readonly drops: readonly Item<DropBody>[];
  readonly claims: readonly Item<ClaimBody>[];
  readonly grants: readonly Item<GrantBody>[];
  readonly events: (city: CityView) => readonly Happening[];
  readonly capabilities: (city: CityView) => ReadonlyMap<string, EventCapabilityMap>;
  readonly unchecked: (city: CityView) => ReadonlyMap<string, ReadonlySet<string>>;
}

const RELEVANT = new Set(["poap/drop", "poap/claim", "poap/grant", "sola/auto", "v02/link"]);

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

const NONE: readonly never[] = [];

function uncheckedOf(city: CityView, r: EventRecords): Map<string, Set<string>> {
  const reviewers = reviewersOf(city);
  const hostsBy = byKey(r.hosts);
  const seenBy = seenByEvent(r.seen.filter((x) => x.body.undo === true));
  const out = new Map<string, Set<string>>();
  for (const event of r.events) {
    const id = ref(event.by, event.key);
    const undos = seenBy.get(id);
    if (!undos) continue;
    const turns = hostsOf(event, hostsBy.get(id) ?? NONE, reviewers);
    for (const x of undos) {
      const own = x.body.event === undefined ? x.by === event.by && x.key.startsWith(`${event.key}~`) : x.body.event === id;
      if (!own || !hostAt(turns, x.by, x.at)) continue;
      const set = out.get(id) ?? new Set<string>();
      set.add(x.body.who);
      out.set(id, set);
    }
  }
  return out;
}

/** Pure order-invariant fold unit for POAP drops, claims, grants, and linked events. */
export function poapUnit(city: string): Unit<Paths<HeldRecord>, PoapSlice> {
  return {
    key: "poap.records",
    reads: [
      { to: city, type: "poap/drop" },
      { to: city, type: "poap/claim" },
      { to: city, type: "poap/grant" },
      { to: city, type: "ev/*" },
      { to: city, type: "sola/auto" },
      { to: city, by: city, type: "v02/link" },
      { to: city, by: city, type: "ev/*" },
    ],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, record, draft) {
      if (record.header.to !== city || !isRelevant(record.header.type)) return state;
      return latest(state, record, (r) => r, draft);
    },
    retract: retractPath,
    view(state): PoapSlice {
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
      const eventRecords = eventRecordsOf(all, city, v02);
      return {
        drops: parseList(all, Drops, city),
        claims: parseList(all, Claims, city),
        grants: parseList(all, Grants, city),
        events: (view: CityView) => calendarOf(view, eventRecords),
        capabilities: (view: CityView) => capabilitiesFromHeld(all, view, v02),
        unchecked: (view: CityView) => uncheckedOf(view, eventRecords),
      };
    },
  };
}
