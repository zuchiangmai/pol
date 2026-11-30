import {
  type CityView,
  calendarFromHeld,
  capabilitiesFromHeld,
  EMPTY_PATHS,
  entriesOf,
  type HeldRecord,
  type Item,
  isReading,
  latest,
  type Paths,
  type RecordType,
  retractPath,
  type Unit,
  v02FromHeld,
} from "@pol/app-kit";
import { MAX_GRANT_CENTS, MIN_GRANT_CENTS, type ZutalkEvent } from "./model.ts";
import type { GrantBody } from "./records.ts";

const DID_RE = /^did:(?:zu|web):[A-Za-z0-9._:%-]+$/;

/** Checks whether `value` is a syntactically valid `did:zu:` or `did:web:` recipient DID. */
export function isGrantDid(value: string): boolean {
  return value.length <= 256 && DID_RE.test(value);
}

function isValidGrantBody(body: GrantBody): boolean {
  return (
    isGrantDid(body.to) &&
    Number.isSafeInteger(body.cents) &&
    body.cents >= MIN_GRANT_CENTS &&
    body.cents <= MAX_GRANT_CENTS &&
    Number.isSafeInteger(body.until) &&
    body.until > 0
  );
}

/** Pure order-invariant fold unit for a city's `talk/grant` records. */
export function zutalkUnit(city: string, Grants: RecordType<GrantBody>): Unit<Paths<HeldRecord>, readonly Item<GrantBody>[]> {
  return {
    key: `zutalk.grants:${city}`,
    reads: [{ to: city, type: Grants.type }],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, record, draft) {
      if (record.header.to !== city || record.header.type !== Grants.type) return state;
      return latest(state, record, (r) => r, draft);
    },
    retract: retractPath,
    view(state) {
      const out: Item<GrantBody>[] = [];
      for (const { value } of entriesOf(state)) {
        if (isReading({ by: value.header.by, body: value.body }, city)) continue;
        const item = Grants.parse(value);
        if (item && isValidGrantBody(item.body)) out.push(item);
      }
      return out;
    },
  };
}

const isEventType = (type: string): boolean => type.startsWith("ev/") || type === "v02/link";

interface ZutalkEventsSlice {
  readonly all: readonly HeldRecord[];
  readonly v02: ReturnType<typeof v02FromHeld>;
}

/** Pure order-invariant fold unit for the city's event records (`ev/*`) and its V0.2 links. */
export function zutalkEventsUnit(city: string): Unit<Paths<HeldRecord>, ZutalkEventsSlice> {
  return {
    key: `zutalk.events:${city}`,
    reads: [
      { to: city, type: "ev/*" },
      { to: city, by: city, type: "v02/link" },
    ],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, record, draft) {
      if (record.header.to !== city || !isEventType(record.header.type)) return state;
      return latest(state, record, (r) => r, draft);
    },
    retract: retractPath,
    view(state) {
      const all = entriesOf(state)
        .map((e) => e.value)
        .sort((a, b) => (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0));
      return { all, v02: v02FromHeld(all, city) };
    },
  };
}

/** Each of the city's events, by ref, read against `view`: its hosts and whether ZuTalk is switched on for it. */
export function zutalkEvents(slice: ZutalkEventsSlice, view: CityView): ReadonlyMap<string, ZutalkEvent> {
  const caps = capabilitiesFromHeld(slice.all, view, slice.v02);
  const out = new Map<string, ZutalkEvent>();
  for (const e of calendarFromHeld(slice.all, view, slice.v02))
    out.set(e.ref, { on: !!caps.get(e.ref)?.zutalk.enabled, hosts: e.hosts?.length ? e.hosts : [e.host] });
  return out;
}
