import {
  EMPTY_PATHS,
  entriesOf,
  GARDEN_REVOKE_TYPE,
  type HeldRecord,
  LINK_TYPE,
  latest,
  type Paths,
  retractPath,
  SEAT_STEP_TYPES,
  type Unit,
} from "@pol/app-kit";
import { QUOTA_GRANT_TYPE } from "@pol/contract/svc/quota";
import { INVITE_TYPE, ROLE_TYPE } from "@pol/zu";

export interface WhoHeld {
  readonly held: readonly HeldRecord[];
  readonly admitted: ReadonlyMap<string, number>;
}

const SEAT_STEPS: ReadonlySet<string> = new Set(SEAT_STEP_TYPES);
const TALK_GRANT_TYPE = "talk/grant";
const GUEST_TYPES: ReadonlySet<string> = new Set([
  "garden/name",
  GARDEN_REVOKE_TYPE,
  "site/card",
  "site/index",
  QUOTA_GRANT_TYPE,
  TALK_GRANT_TYPE,
]);

function isRelevant(city: string, record: HeldRecord): boolean {
  const { to, type, by } = record.header;
  if (to !== city) return false;
  if (type === LINK_TYPE) return by === city;
  return type === INVITE_TYPE || type === ROLE_TYPE || GUEST_TYPES.has(type) || SEAT_STEPS.has(type);
}

const byAtCid = (a: HeldRecord, b: HeldRecord): number => Number(a.header.at) - Number(b.header.at) || a.cid.compare(b.cid);

export function whoUnit(city: string): Unit<Paths<HeldRecord>, WhoHeld> {
  return {
    key: "who.records",
    reads: [
      { to: city, type: INVITE_TYPE },
      { to: city, type: ROLE_TYPE },
      { to: city, type: "garden/name" },
      { to: city, type: GARDEN_REVOKE_TYPE },
      { to: city, type: "site/card" },
      { to: city, type: "site/index" },
      { to: city, type: QUOTA_GRANT_TYPE },
      { to: city, type: TALK_GRANT_TYPE },
      { to: city, by: city, type: LINK_TYPE },
      ...SEAT_STEP_TYPES.map((type) => ({ to: city, type })),
    ],
    version: 2,
    init: () => EMPTY_PATHS,
    apply(state, record, draft) {
      if (!isRelevant(city, record)) return state;
      return latest(state, record, (r) => r, draft);
    },
    retract: retractPath,
    view(state): WhoHeld {
      const held = entriesOf(state)
        .map((e) => e.value)
        .sort(byAtCid);
      const byCity = new Map<string, number>();
      const joined = new Map<string, number>();
      for (const r of held) {
        if (r.header.type !== ROLE_TYPE) continue;
        const body = (r.body ?? {}) as { who?: unknown; kind?: unknown; ok?: unknown };
        if (typeof body.who !== "string" || body.kind !== "resident" || body.ok !== true) continue;
        const into = r.header.by === body.who ? joined : byCity;
        if (!into.has(body.who)) into.set(body.who, Number(r.header.at));
      }
      return { held, admitted: new Map([...joined, ...byCity]) };
    },
  };
}
