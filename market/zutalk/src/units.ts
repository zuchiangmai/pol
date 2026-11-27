// Pure order-invariant projection unit for `@pol-market/zutalk`: folds
// `talk/grant` records written to the city into validated grant items.

import {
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
} from "@pol/app-kit";
import { MAX_GRANT_CENTS, MIN_GRANT_CENTS } from "./model.ts";
import type { GrantBody } from "./records.ts";

const DID_RE = /^did:(?:zu|web):[A-Za-z0-9._:%-]+$/;

/** Checks whether `value` is a syntactically valid `did:zu:` or `did:web:` recipient DID. */
export function isGrantDid(value: string): boolean {
  return value.length <= 256 && DID_RE.test(value);
}

/** Checks whether a parsed `GrantBody` satisfies protocol bounds. */
export function isValidGrantBody(body: GrantBody): boolean {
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
