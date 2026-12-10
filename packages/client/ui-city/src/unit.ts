import { CITY_CARD_KEY, CITY_CARD_TYPE } from "@pol/contract/city";
import { EMPTY_PATHS, entriesOf, latest, type Paths, type Unit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import {
  type CityState,
  cityState,
  type GovernanceRecord,
  INVITE_TYPE,
  type Invitation,
  orderChain,
  parseInvitation,
  parseRoleBody,
  ROLE_TYPE,
  SEAT_STEP_TYPES,
  type SeatStep,
} from "@pol/zu";

interface CityRolesState {
  readonly roles: ReadonlyMap<string, HeldRecord>;
  readonly invites: Paths<HeldRecord>;
  readonly seats: Paths<HeldRecord>;
  readonly card: HeldRecord | undefined;
}

export interface CityRolesView {
  readonly state: CityState;
  readonly cardCid: string | undefined;
}

const EMPTY_STATE: CityRolesState = { roles: new Map(), invites: EMPTY_PATHS, seats: EMPTY_PATHS, card: undefined };
const SEAT_TYPES: ReadonlySet<string> = new Set(SEAT_STEP_TYPES);

export function cityRolesUnit(city: string, settleMs = 250): Unit<CityRolesState, CityRolesView> {
  return {
    key: "ui-city.roles",
    reads: [
      { to: city, type: ROLE_TYPE, all: true },
      { to: city, type: INVITE_TYPE },
      ...SEAT_STEP_TYPES.map((type) => ({ to: city, type })),
      { by: city, to: city, type: CITY_CARD_TYPE, key: CITY_CARD_KEY },
    ],
    version: 2,
    settleMs,
    localOnly: true,
    init: () => EMPTY_STATE,
    apply(state, record, draft) {
      if (record.header.to !== city) return state;
      const id = record.cid.toString();
      if (record.header.type === ROLE_TYPE) {
        if (state.roles.has(id)) return state;
        const roles = new Map(state.roles);
        roles.set(id, record);
        return { roles, invites: state.invites, seats: state.seats, card: state.card };
      }
      if (record.header.type === INVITE_TYPE) {
        const invites = latest(state.invites, record, (r) => r, draft);
        return invites === state.invites ? state : { roles: state.roles, invites, seats: state.seats, card: state.card };
      }
      if (SEAT_TYPES.has(record.header.type)) {
        const seats = latest(state.seats, record, (r) => r, draft);
        return seats === state.seats ? state : { roles: state.roles, invites: state.invites, seats, card: state.card };
      }
      if (record.header.type === CITY_CARD_TYPE && record.header.by === city && record.header.key === CITY_CARD_KEY) {
        const prev = state.card;
        if (
          prev !== undefined &&
          (BigInt(prev.header.at) > BigInt(record.header.at) ||
            (BigInt(prev.header.at) === BigInt(record.header.at) && prev.cid.toString() >= id))
        ) {
          return state;
        }
        return { roles: state.roles, invites: state.invites, seats: state.seats, card: record };
      }
      return state;
    },
    view(state) {
      const records: GovernanceRecord[] = [...state.roles.values()].map((r) => ({
        cid: r.cid,
        header: r.header,
        body: r.body && parseRoleBody(r.body),
      }));
      const invitations: Invitation[] = [];
      for (const { value: r } of entriesOf(state.invites)) {
        const inv = parseInvitation(r.cid, r.header, r.body);
        if (inv) invitations.push(inv);
      }
      const seatSteps: SeatStep[] = entriesOf(state.seats).map(({ value: r }) => ({
        cid: r.cid,
        header: r.header,
        body: r.body,
      }));
      const { chain } = orderChain(records);
      return { state: cityState(city, chain, invitations, seatSteps), cardCid: state.card?.cid.toString() };
    },
  };
}
