// Pure projection unit for @pol/client/ui-city: incrementally folds city/role and city/invite governance records
// into CityState via orderChain + cityState (matching @pol/contract/city's readCity).

import { CITY_CARD_KEY, CITY_CARD_TYPE } from "@pol/contract/city";
import type { Unit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import {
  type CityState,
  cityState,
  type GovernanceRecord,
  INVITE_TYPE,
  type Invitation,
  orderChain,
  parseInviteBody,
  parseRoleBody,
  ROLE_TYPE,
} from "@pol/zu";

export interface CityRolesState {
  readonly roles: ReadonlyMap<string, HeldRecord>;
  readonly invites: ReadonlyMap<string, HeldRecord>;
  readonly card: HeldRecord | undefined;
}

export interface CityRolesView {
  readonly state: CityState;
  readonly cardCid: string | undefined;
}

const EMPTY_STATE: CityRolesState = { roles: new Map(), invites: new Map(), card: undefined };

/** Pure order-invariant fold unit computing a city's governance state from its local `city/role`, `city/invite`, and `pol/city` records. */
export function cityRolesUnit(city: string, settleMs = 250): Unit<CityRolesState, CityRolesView> {
  return {
    key: "ui-city.roles",
    reads: [
      { to: city, type: ROLE_TYPE, all: true },
      { to: city, type: INVITE_TYPE },
      { by: city, to: city, type: CITY_CARD_TYPE, key: CITY_CARD_KEY },
    ],
    version: 1,
    settleMs,
    localOnly: true,
    init: () => EMPTY_STATE,
    apply(state, record) {
      if (record.header.to !== city) return state;
      const id = record.cid.toString();
      if (record.header.type === ROLE_TYPE) {
        if (state.roles.has(id)) return state;
        const roles = new Map(state.roles);
        roles.set(id, record);
        return { roles, invites: state.invites, card: state.card };
      }
      if (record.header.type === INVITE_TYPE) {
        if (state.invites.has(id)) return state;
        const invites = new Map(state.invites);
        invites.set(id, record);
        return { roles: state.roles, invites, card: state.card };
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
        return { roles: state.roles, invites: state.invites, card: record };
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
      for (const r of state.invites.values()) {
        const hash = r.body && parseInviteBody(r.body);
        if (hash) invitations.push({ cid: r.cid, header: r.header, hash });
      }
      const { chain } = orderChain(records);
      return { state: cityState(city, chain, invitations), cardCid: state.card?.cid.toString() };
    },
  };
}
