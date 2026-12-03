import {
  type BadgeDefBody,
  BadgeDefs,
  type BadgeGrantBody,
  BadgeGrants,
  type CohortDefBody,
  CohortDefs,
  EMPTY_PATHS,
  entriesOf,
  type HeldRecord,
  type Item,
  latest,
  type Paths,
  type PoapClaimFactBody,
  PoapClaimFacts,
  type PoapDropFactBody,
  PoapDropFacts,
  type PoapGrantFactBody,
  PoapGrantFacts,
  retractPath,
  type Unit,
} from "@pol/app-kit";

type RoleEntry =
  | { readonly tag: "badge"; readonly item: Item<BadgeDefBody> }
  | { readonly tag: "grant"; readonly item: Item<BadgeGrantBody> }
  | { readonly tag: "cohort"; readonly item: Item<CohortDefBody> }
  | { readonly tag: "poapDrop"; readonly item: Item<PoapDropFactBody> }
  | { readonly tag: "poapClaim"; readonly item: Item<PoapClaimFactBody> }
  | { readonly tag: "poapGrant"; readonly item: Item<PoapGrantFactBody> };

/** Eagerly decoded records used by `@pol-market/role` to fold badges, cohorts, and POAP facts. */
export interface RoleSlice {
  readonly badges: readonly Item<BadgeDefBody>[];
  readonly grants: readonly Item<BadgeGrantBody>[];
  readonly cohorts: readonly Item<CohortDefBody>[];
  readonly poapDrops: readonly Item<PoapDropFactBody>[];
  readonly poapClaims: readonly Item<PoapClaimFactBody>[];
  readonly poapGrants: readonly Item<PoapGrantFactBody>[];
}

function isRelevant(type: string): boolean {
  return (
    type === BadgeDefs.type ||
    type === BadgeGrants.type ||
    type === CohortDefs.type ||
    type === PoapDropFacts.type ||
    type === PoapClaimFacts.type ||
    type === PoapGrantFacts.type
  );
}

function decodeRoleEntry(rec: HeldRecord): RoleEntry | undefined {
  switch (rec.header.type) {
    case BadgeDefs.type: {
      const item = BadgeDefs.parse(rec);
      return item ? { tag: "badge", item } : undefined;
    }
    case BadgeGrants.type: {
      const item = BadgeGrants.parse(rec);
      return item ? { tag: "grant", item } : undefined;
    }
    case CohortDefs.type: {
      const item = CohortDefs.parse(rec);
      return item ? { tag: "cohort", item } : undefined;
    }
    case PoapDropFacts.type: {
      const item = PoapDropFacts.parse(rec);
      return item ? { tag: "poapDrop", item } : undefined;
    }
    case PoapClaimFacts.type: {
      const item = PoapClaimFacts.parse(rec);
      return item ? { tag: "poapClaim", item } : undefined;
    }
    case PoapGrantFacts.type: {
      const item = PoapGrantFacts.parse(rec);
      return item ? { tag: "poapGrant", item } : undefined;
    }
    default:
      return undefined;
  }
}

/** Pure projection unit folding city role, badge, cohort, and POAP records for `@pol-market/role`. */
export const roleRecordsUnit = (city: string): Unit<Paths<RoleEntry>, RoleSlice> => ({
  key: `role.records:${city}`,
  version: 1,
  reads: [
    { to: city, type: BadgeDefs.type },
    { to: city, type: BadgeGrants.type },
    { to: city, type: CohortDefs.type },
    { to: city, type: PoapDropFacts.type },
    { to: city, type: PoapClaimFacts.type },
    { to: city, type: PoapGrantFacts.type },
  ],
  init: () => EMPTY_PATHS,
  apply(state, rec, draft) {
    if (rec.header.to !== city || !isRelevant(rec.header.type)) return state;
    return latest(state, rec, decodeRoleEntry, draft);
  },
  retract: retractPath,
  view(state): RoleSlice {
    const sorted = entriesOf(state)
      .slice()
      .sort((a, b) => b.at - a.at || a.rawCid.compare(b.rawCid));
    const badges: Item<BadgeDefBody>[] = [];
    const grants: Item<BadgeGrantBody>[] = [];
    const cohorts: Item<CohortDefBody>[] = [];
    const poapDrops: Item<PoapDropFactBody>[] = [];
    const poapClaims: Item<PoapClaimFactBody>[] = [];
    const poapGrants: Item<PoapGrantFactBody>[] = [];
    for (const { value } of sorted) {
      switch (value.tag) {
        case "badge":
          badges.push(value.item);
          break;
        case "grant":
          grants.push(value.item);
          break;
        case "cohort":
          cohorts.push(value.item);
          break;
        case "poapDrop":
          poapDrops.push(value.item);
          break;
        case "poapClaim":
          poapClaims.push(value.item);
          break;
        case "poapGrant":
          poapGrants.push(value.item);
          break;
      }
    }
    return { badges, grants, cohorts, poapDrops, poapClaims, poapGrants };
  },
});
