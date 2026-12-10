import {
  Cards,
  isReadingBody,
  isStandIn,
  LINK_TYPE,
  NO_SEATS,
  parseHeld,
  SEAT_STEP_TYPES,
  type Seats,
  seatOfDid,
  seatPathOf,
  seatsOf,
  standIn,
  v02FromHeld,
} from "@pol/app-kit";
import { type CardBody, CITY_CARD_KEY, CITY_CARD_TYPE, cardOf } from "@pol/contract/city";
import {
  compareCid,
  EMPTY_PATHS,
  entriesOf,
  latest,
  type Paths,
  type RecordPath,
  retractPath,
  retractRecordsAtPath,
  type Unit,
} from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import {
  CityFold,
  type Invitation as CityInvitation,
  cityState,
  type GovernanceRecord,
  hasRole,
  heldAt,
  INVITE_TYPE,
  type OfficeTerm,
  officeTerms,
  orderChain,
  parseInvitation,
  parseInviteBody,
  parseRoleBody,
  ROLE_TYPE,
  type SeatStep,
  seatDid,
  toHex,
} from "@pol/zu";

const GARDEN_NAME = "garden/name";
const SEAT_STEPS: ReadonlySet<string> = new Set(SEAT_STEP_TYPES);

interface PassportCityCard {
  readonly name: string;
  readonly about: string;
  readonly admit?: "open" | "manual";
  readonly closed?: number;
}

interface PassportStay {
  readonly from: number;
  readonly until?: number;
}

interface PassportCityFold {
  readonly card: PassportCityCard | undefined;
  readonly residents: ReadonlySet<string>;
  readonly coordinators: ReadonlySet<string>;
  readonly terms: readonly OfficeTerm[];
  readonly waiting: ReadonlySet<string>;
  readonly stays: ReadonlyMap<string, PassportStay>;
}

interface PassportFoldState {
  readonly roles: ReadonlyMap<string, HeldRecord>;
  readonly invitesAll: ReadonlyMap<string, HeldRecord>;
  readonly invitesLatest: Paths<HeldRecord>;
  readonly cityCards: Paths<CardBody>;
  readonly siteCards: Paths<HeldRecord>;
  readonly v02Links: Paths<HeldRecord>;
  readonly gardenNames: Paths<HeldRecord>;
  readonly seatClaims: Paths<HeldRecord>;
}

export interface PassportFoldView {
  readonly revision: number;
  readonly closed: string;
  readonly joinedByDid: ReadonlyMap<string, readonly string[]>;
  readonly cities: ReadonlyMap<string, PassportCityFold>;
  readonly inviteAuthors: ReadonlyMap<string, { readonly city: string; readonly by: string }>;
  readonly inviteCidsByHash: ReadonlyMap<string, string>;
  readonly siteNames: ReadonlyMap<string, string>;
  readonly handles: ReadonlyMap<string, string>;
  readonly seats: ReadonlyMap<string, Seats>;
}

const EMPTY_STATE: PassportFoldState = {
  roles: new Map(),
  invitesAll: new Map(),
  invitesLatest: EMPTY_PATHS,
  cityCards: EMPTY_PATHS,
  siteCards: EMPTY_PATHS,
  v02Links: EMPTY_PATHS,
  gardenNames: EMPTY_PATHS,
  seatClaims: EMPTY_PATHS,
};

function sameRecordStanding(prev: HeldRecord | undefined, next: HeldRecord): boolean {
  return (
    prev !== undefined && (prev.pending === true) === (next.pending === true) && (prev.body !== undefined) === (next.body !== undefined)
  );
}

function toPassportCard(body: CardBody): PassportCityCard {
  return {
    name: body.name.trim(),
    about: body.about?.trim() ?? "",
    ...(body.admit ? { admit: body.admit } : {}),
    ...(body.closed !== undefined ? { closed: body.closed } : {}),
  };
}

function computeCityFold(
  city: string,
  roleRecords: readonly HeldRecord[],
  inviteRecords: readonly HeldRecord[],
  seatStepRecords: readonly HeldRecord[],
  card: PassportCityCard | undefined,
): PassportCityFold {
  const governance: GovernanceRecord[] = roleRecords.map((r) => ({
    cid: r.cid,
    header: r.header,
    body: r.body && parseRoleBody(r.body),
  }));
  const invitations: CityInvitation[] = [];
  for (const r of inviteRecords) {
    const parsed = parseInvitation(r.cid, r.header, r.body);
    if (parsed) invitations.push(parsed);
  }
  const seatSteps: SeatStep[] = seatStepRecords.map((r) => ({
    cid: r.cid,
    header: r.header,
    body: r.body,
  }));
  const { chain } = orderChain(governance);
  const state = cityState(city, chain, invitations, seatSteps);
  const terms = officeTerms(city, chain, invitations, seatSteps);
  const residents = new Set(state.residents);
  const coordinators = new Set<string>();
  for (const did of residents) {
    if (hasRole(state, did, "coordinator")) coordinators.add(did);
  }
  const candidates = new Set<string>(residents);
  for (const { body } of chain) {
    if (body?.kind === "resident") candidates.add(body.who);
  }
  for (const inv of invitations) {
    candidates.add(seatDid(inv.cid.toString()));
  }
  for (const step of seatSteps) {
    candidates.add(step.header.by);
    const who = step.body?.who;
    if (typeof who === "string" && who !== "") candidates.add(who);
  }
  for (const settled of state.seatDids.values()) candidates.add(settled);
  const waiting = new Set(state.waiting.keys());

  const stays = new Map<string, PassportStay>();
  if (candidates.size > 0) {
    const fold = new CityFold(city);
    let at = Number.NEGATIVE_INFINITY;
    const tracker = new Map<string, { was: boolean; from: number | undefined; until: number | undefined }>();
    for (const did of candidates) tracker.set(did, { was: false, from: undefined, until: undefined });
    const syncTracker = (stepAt: number): void => {
      at = Math.max(at, Number.isFinite(stepAt) ? stepAt : 0);
      for (const [did, item] of tracker) {
        const is = fold.residents.has(did);
        if (is && !item.was) {
          item.from = at;
          item.until = undefined;
        } else if (!is && item.was) {
          item.until = at;
        }
        item.was = is;
      }
    };
    for (const record of chain) {
      fold.apply(record, invitations, seatSteps, syncTracker);
      syncTracker(Number(record.header.at));
    }
    fold.finish(invitations, seatSteps, syncTracker);
    for (const [did, item] of tracker) {
      if (item.from !== undefined) {
        stays.set(did, item.until === undefined ? { from: item.from } : { from: item.from, until: item.until });
      }
    }
  }

  return { card, residents, coordinators, terms, waiting, stays };
}

function retractState(state: PassportFoldState, path: RecordPath): PassportFoldState {
  const roles = retractRecordsAtPath(state.roles, path);
  const invitesAll = retractRecordsAtPath(state.invitesAll, path);
  const invitesLatest = retractPath(state.invitesLatest, path);
  const cityCards = retractPath(state.cityCards, path);
  const siteCards = retractPath(state.siteCards, path);
  const v02Links = retractPath(state.v02Links, path);
  const gardenNames = retractPath(state.gardenNames, path);
  const seatClaims = retractPath(state.seatClaims, path);
  if (
    roles === state.roles &&
    invitesAll === state.invitesAll &&
    invitesLatest === state.invitesLatest &&
    cityCards === state.cityCards &&
    siteCards === state.siteCards &&
    v02Links === state.v02Links &&
    gardenNames === state.gardenNames &&
    seatClaims === state.seatClaims
  ) {
    return state;
  }
  return { roles, invitesAll, invitesLatest, cityCards, siteCards, v02Links, gardenNames, seatClaims };
}

export function passportBookletUnit(): Unit<PassportFoldState, PassportFoldView> {
  return {
    key: "passport.booklet",
    reads: [
      { type: ROLE_TYPE, all: true },
      { type: INVITE_TYPE, all: true },
      { type: CITY_CARD_TYPE, key: CITY_CARD_KEY },
      { type: "site/card" },
      { type: LINK_TYPE },
      { type: GARDEN_NAME },
      ...SEAT_STEP_TYPES.map((type) => ({ type })),
    ],
    version: 6,
    localOnly: true,
    init: () => EMPTY_STATE,
    apply(state, record) {
      const { type, key, by, to } = record.header;
      const id = record.cid.toString();
      if (type === ROLE_TYPE) {
        if (sameRecordStanding(state.roles.get(id), record)) return state;
        const roles = new Map(state.roles);
        roles.set(id, record);
        return { ...state, roles };
      }
      if (type === INVITE_TYPE) {
        const invitesLatest = latest(state.invitesLatest, record, (r) => r);
        const sameAll = sameRecordStanding(state.invitesAll.get(id), record);
        if (sameAll && invitesLatest === state.invitesLatest) return state;
        const invitesAll = sameAll ? state.invitesAll : new Map(state.invitesAll).set(id, record);
        return { ...state, invitesAll, invitesLatest };
      }
      if (type === CITY_CARD_TYPE && key === CITY_CARD_KEY) {
        const cityCards = latest(state.cityCards, record, (r) => (r.header.by === r.header.to ? cardOf(r.body) : undefined));
        return cityCards === state.cityCards ? state : { ...state, cityCards };
      }
      if (type === "site/card") {
        if (key !== "card" && seatPathOf(key)?.key !== "card" && !(by === to && isReadingBody(record.body))) return state;
        const siteCards = latest(state.siteCards, record, (r) => r);
        return siteCards === state.siteCards ? state : { ...state, siteCards };
      }
      if (type === LINK_TYPE) {
        if (by !== to) return state;
        const v02Links = latest(state.v02Links, record, (r) => r);
        return v02Links === state.v02Links ? state : { ...state, v02Links };
      }
      if (type === GARDEN_NAME) {
        const gardenNames = latest(state.gardenNames, record, (r) => r);
        return gardenNames === state.gardenNames ? state : { ...state, gardenNames };
      }
      if (SEAT_STEPS.has(type)) {
        const seatClaims = latest(state.seatClaims, record, (r) => r);
        return seatClaims === state.seatClaims ? state : { ...state, seatClaims };
      }
      return state;
    },
    retract: retractState,
    view(state) {
      const rolesByCity = new Map<string, HeldRecord[]>();
      const joinedSets = new Map<string, Set<string>>();
      for (const r of state.roles.values()) {
        const city = r.header.to;
        if (city) {
          let list = rolesByCity.get(city);
          if (!list) {
            list = [];
            rolesByCity.set(city, list);
          }
          list.push(r);
          if (r.body?.who === r.header.by && r.body.kind === "resident" && r.body.ok === true) {
            let set = joinedSets.get(r.header.by);
            if (!set) {
              set = new Set();
              joinedSets.set(r.header.by, set);
            }
            set.add(city);
          }
        }
      }
      for (const list of rolesByCity.values()) {
        list.sort((a, b) => Number(a.header.at) - Number(b.header.at) || compareCid(a.cid, b.cid));
      }

      const invitesByCity = new Map<string, HeldRecord[]>();
      for (const entry of entriesOf(state.invitesLatest)) {
        const city = entry.value.header.to;
        if (!city) continue;
        let list = invitesByCity.get(city);
        if (!list) {
          list = [];
          invitesByCity.set(city, list);
        }
        list.push(entry.value);
      }
      for (const list of invitesByCity.values()) {
        list.sort((a, b) => Number(a.header.at) - Number(b.header.at) || compareCid(a.cid, b.cid));
      }

      const inviteAuthors = new Map<string, { readonly city: string; readonly by: string }>();
      const inviteCidsByHash = new Map<string, string>();
      for (const [cid, r] of state.invitesAll) {
        if (!r.header.to) continue;
        inviteAuthors.set(cid, { city: r.header.to, by: r.header.by });
        const hash = r.body && parseInviteBody(r.body);
        if (hash) inviteCidsByHash.set(`${r.header.to}\u0000${toHex(hash)}`, cid);
      }
      for (const [city, list] of invitesByCity) {
        for (const r of list) {
          const hash = r.body && parseInviteBody(r.body);
          if (hash) inviteCidsByHash.set(`${city}\u0000${toHex(hash)}`, r.cid.toString());
        }
      }

      const cardsByCity = new Map<string, PassportCityCard>();
      for (const entry of entriesOf(state.cityCards)) {
        if (
          entry.value.name !== "" ||
          entry.value.about !== undefined ||
          entry.value.admit !== undefined ||
          entry.value.closed !== undefined
        ) {
          cardsByCity.set(entry.by, toPassportCard(entry.value));
        }
      }

      const claimsByCity = new Map<string, HeldRecord[]>();
      for (const entry of entriesOf(state.seatClaims)) {
        const city = entry.value.header.to;
        if (city) claimsByCity.set(city, [...(claimsByCity.get(city) ?? []), entry.value]);
      }

      const allCities = new Set<string>([...rolesByCity.keys(), ...invitesByCity.keys(), ...cardsByCity.keys(), ...claimsByCity.keys()]);
      const cities = new Map<string, PassportCityFold>();
      for (const city of [...allCities].sort()) {
        cities.set(
          city,
          computeCityFold(
            city,
            rolesByCity.get(city) ?? [],
            invitesByCity.get(city) ?? [],
            claimsByCity.get(city) ?? [],
            cardsByCity.get(city),
          ),
        );
      }
      for (const [city, fold] of cities) {
        for (const did of fold.residents) {
          if (seatOfDid(did) !== undefined) continue;
          let set = joinedSets.get(did);
          if (!set) {
            set = new Set();
            joinedSets.set(did, set);
          }
          set.add(city);
        }
      }
      const joinedByDid = new Map<string, readonly string[]>();
      for (const [did, set] of joinedSets) joinedByDid.set(did, [...set].sort());
      const seats = new Map<string, Seats>();
      for (const [city, invites] of invitesByCity) {
        const terms = cities.get(city)?.terms ?? [];
        const office = (did: string, at: number): boolean => heldAt(terms, did, "coordinator", at);
        seats.set(city, seatsOf([...invites, ...(claimsByCity.get(city) ?? [])], city, office));
      }

      const siteHeldByCity = new Map<string, HeldRecord[]>();
      for (const entry of entriesOf(state.siteCards)) {
        const city = entry.value.header.to;
        if (!city) continue;
        let list = siteHeldByCity.get(city);
        if (!list) {
          list = [];
          siteHeldByCity.set(city, list);
        }
        list.push(entry.value);
      }
      for (const entry of entriesOf(state.v02Links)) {
        const city = entry.value.header.to;
        if (!city) continue;
        let list = siteHeldByCity.get(city);
        if (!list) {
          list = [];
          siteHeldByCity.set(city, list);
        }
        list.push(entry.value);
      }
      const siteNames = new Map<string, string>();
      for (const [city, held] of siteHeldByCity) {
        const citySeats = seats.get(city) ?? NO_SEATS;
        const realCards = citySeats.with(parseHeld(held, Cards, city)).filter((c) => c.key === "card");
        const archive = v02FromHeld(held, city);
        const archivedCards = archive.of(Cards);
        const byStandIn = new Map<string, string>();
        for (const c of archivedCards) {
          if (c.body.name !== "" && !byStandIn.has(c.by)) byStandIn.set(c.by, c.body.name);
        }
        for (const c of realCards) {
          if (c.body.name !== "" && seatOfDid(c.by) === undefined) {
            siteNames.set(`${city}\u0000${c.by}`, c.body.name);
          }
        }
        for (const c of realCards) {
          if (c.body.name === "") continue;
          if (!siteNames.has(`${city}\u0000${c.by}`)) siteNames.set(`${city}\u0000${c.by}`, c.body.name);
          const claimedBy = citySeats.did(c.by);
          if (claimedBy !== c.by && !siteNames.has(`${city}\u0000${claimedBy}`)) {
            siteNames.set(`${city}\u0000${claimedBy}`, c.body.name);
          }
        }
        for (const [stand, name] of byStandIn) {
          if (!siteNames.has(`${city}\u0000${stand}`)) siteNames.set(`${city}\u0000${stand}`, name);
          const linked = archive.links.did(stand);
          if (linked !== stand && !siteNames.has(`${city}\u0000${linked}`)) {
            siteNames.set(`${city}\u0000${linked}`, name);
          }
        }
      }
      for (const [city, held] of siteHeldByCity) {
        const archive = v02FromHeld(held, city);
        for (const r of held) {
          const did = r.header.by;
          if (siteNames.has(`${city}\u0000${did}`)) continue;
          const old = isStandIn(did) ? did : archive.links.old(did) !== undefined ? standIn(archive.links.old(did) ?? "") : undefined;
          if (old !== undefined) {
            const fallback = siteNames.get(`${city}\u0000${old}`);
            if (fallback !== undefined) siteNames.set(`${city}\u0000${did}`, fallback);
          }
        }
      }

      const bestHandle = new Map<string, { at: number; cid: string; handle: string }>();
      for (const entry of entriesOf(state.gardenNames)) {
        const city = entry.value.header.to;
        if (!city || !entry.value.body) continue;
        const k = `${city}\u0000${entry.by}`;
        const prev = bestHandle.get(k);
        if (!prev || entry.at > prev.at || (entry.at === prev.at && compareCid(entry.cid, prev.cid) > 0)) {
          bestHandle.set(k, { at: entry.at, cid: entry.cid, handle: entry.key });
        }
      }
      const handles = new Map<string, string>();
      for (const [k, v] of bestHandle) handles.set(k, v.handle);

      return {
        revision:
          state.roles.size +
          state.invitesAll.size +
          state.cityCards.size +
          state.siteCards.size +
          state.v02Links.size +
          state.gardenNames.size +
          state.seatClaims.size,
        closed: [...state.cityCards]
          .flatMap(([, entry]) => (entry.value?.closed === undefined ? [] : [`${entry.by}@${entry.value.closed}`]))
          .sort()
          .join(" "),
        joinedByDid,
        cities,
        inviteAuthors,
        inviteCidsByHash,
        siteNames,
        handles,
        seats,
      };
    },
  };
}
