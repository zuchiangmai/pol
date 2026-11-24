// Pure projection unit for @pol/client/ui-city: incrementally folds city/role and city/invite governance records
// into CityState via orderChain + cityState (matching @pol/contract/city's readCity).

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
}

export interface CityRolesView {
  readonly state: CityState;
}

const EMPTY_STATE: CityRolesState = { roles: new Map(), invites: new Map() };

/** Pure order-invariant fold unit computing a city's governance state from its local `city/role` and `city/invite` records. */
export function cityRolesUnit(city: string, settleMs = 250): Unit<CityRolesState, CityRolesView> {
  return {
    key: "ui-city.roles",
    reads: [
      { to: city, type: ROLE_TYPE, all: true },
      { to: city, type: INVITE_TYPE },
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
        return { roles, invites: state.invites };
      }
      if (record.header.type === INVITE_TYPE) {
        if (state.invites.has(id)) return state;
        const invites = new Map(state.invites);
        invites.set(id, record);
        return { roles: state.roles, invites };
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
      return { state: cityState(city, chain, invitations) };
    },
  };
}
