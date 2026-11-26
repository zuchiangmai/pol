// Pure projection unit for @pol/app-passport: folds only the five record types the booklet depends on
// (city/role, city/invite, pol/city card, site/card, garden/name) order-invariantly, ignoring unrelated records.

import { CITY_CARD_KEY, CITY_CARD_TYPE, cardOf } from "@pol/contract/city";
import { EMPTY_PATHS, latest, type Paths, type Unit } from "@pol/contract/projection";
import { INVITE_TYPE, ROLE_TYPE } from "@pol/zu";

const GARDEN_NAME = "garden/name";

export interface PassportFoldState {
  readonly roles: ReadonlyMap<string, boolean>;
  readonly invites: ReadonlyMap<string, boolean>;
  readonly cityCards: Paths<{ readonly name: string; readonly about: string; readonly closed?: number }>;
  readonly siteCards: Paths<string>;
  readonly gardenNames: Paths<string>;
}

export interface PassportFoldView {
  readonly revision: number;
  /** The cities whose card says they are closed, with when (zumind 0184): a city that closes or opens again is read again. */
  readonly closed: string;
}

const EMPTY_STATE: PassportFoldState = {
  roles: new Map(),
  invites: new Map(),
  cityCards: EMPTY_PATHS,
  siteCards: EMPTY_PATHS,
  gardenNames: EMPTY_PATHS,
};

const trimText = (x: unknown): string => (typeof x === "string" ? x.trim() : "");

/** Pure order-invariant fold unit over the five record families read by the passport booklet. */
export function passportBookletUnit(): Unit<PassportFoldState, PassportFoldView> {
  return {
    key: "passport.booklet",
    reads: [
      { type: ROLE_TYPE, all: true },
      { type: INVITE_TYPE, all: true },
      { type: CITY_CARD_TYPE, key: CITY_CARD_KEY },
      { type: "site/card", key: "card" },
      { type: GARDEN_NAME },
    ],
    version: 2,
    localOnly: true,
    init: () => EMPTY_STATE,
    apply(state, record) {
      const { type, key } = record.header;
      const id = record.cid.toString();
      const pending = record.pending === true;
      if (type === ROLE_TYPE) {
        if (state.roles.get(id) === pending) return state;
        const roles = new Map(state.roles);
        roles.set(id, pending);
        return { ...state, roles };
      }
      if (type === INVITE_TYPE) {
        if (state.invites.get(id) === pending) return state;
        const invites = new Map(state.invites);
        invites.set(id, pending);
        return { ...state, invites };
      }
      if (type === CITY_CARD_TYPE && key === CITY_CARD_KEY) {
        const cityCards = latest(state.cityCards, record, (r) => {
          const closed = cardOf(r.body)?.closed;
          return r.body
            ? { name: trimText(r.body.name), about: trimText(r.body.about), ...(closed === undefined ? {} : { closed }) }
            : undefined;
        });
        return cityCards === state.cityCards ? state : { ...state, cityCards };
      }
      if (type === "site/card" && key === "card") {
        const siteCards = latest(state.siteCards, record, (r) => (r.body ? trimText(r.body.name) : undefined));
        return siteCards === state.siteCards ? state : { ...state, siteCards };
      }
      if (type === GARDEN_NAME) {
        const gardenNames = latest(state.gardenNames, record, (r) => (r.body ? r.header.key : undefined));
        return gardenNames === state.gardenNames ? state : { ...state, gardenNames };
      }
      return state;
    },
    view(state) {
      return {
        revision: state.roles.size + state.invites.size + state.cityCards.size + state.siteCards.size + state.gardenNames.size,
        closed: [...state.cityCards]
          .flatMap(([, entry]) => (entry.value?.closed === undefined ? [] : [`${entry.by}@${entry.value.closed}`]))
          .sort()
          .join(" "),
      };
    },
  };
}
