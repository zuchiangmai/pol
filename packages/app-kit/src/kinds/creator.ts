import { type CityView, resolveCityDid } from "@pol/contract/city";
import { Cid, DRISL, isAcceptedDid, seatOfDid } from "@pol/zu";
import { type Infer, type Schema, s } from "../schema.ts";

const CreatorShape = s.object({
  did: s.optional(s.text(512)),
  name: s.optional(s.text(160)),
  type: s.optional(s.oneOf("Person", "Organization")),
  url: s.optional(s.text(2000)),
  roleName: s.optional(s.text(160)),
});

export type Creator = Infer<typeof CreatorShape>;
export const MAX_CREATORS = 50;

export function isCreatorDid(did: string): boolean {
  if (isAcceptedDid(did)) return true;
  const seat = seatOfDid(did);
  if (!seat) return false;
  try {
    const cid = Cid.parse(seat);
    return cid.codec === DRISL && cid.toString() === seat;
  } catch {
    return false;
  }
}

export function isCreditUrl(url: string): boolean {
  if (!/^https?:\/\/[^/?#\s@\\]+(?:[/?#][^\s\\]*)?$/i.test(url)) return false;
  try {
    const parsed = new URL(url);
    return !!parsed.hostname && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

const CreditListShape = s.array(CreatorShape, MAX_CREATORS);
export const CreatorList: Schema<readonly Creator[]> = {
  ...CreditListShape,
  is(value): value is readonly Creator[] {
    if (!CreditListShape.is(value) || !value.length) return false;
    const seen = new Set<string>();
    for (const person of value) {
      if (Object.keys(person).some((key) => !Object.hasOwn(CreatorShape.field.fields ?? {}, key))) return false;
      const { did, name, type, url, roleName } = person;
      if ((!name && !did) || (did && !isCreatorDid(did)) || (url && !isCreditUrl(url))) return false;
      const key = JSON.stringify([did, name, type, url, roleName]);
      if (seen.has(key)) return false;
      seen.add(key);
    }
    return true;
  },
};

export const creatorFields = {
  creator: s.optional(
    s.doc(CreatorList, "Creators in credit order. Give each a DID, a reserved DID or a name. Only DIDs link to profiles."),
  ),
  creditText: s.optional(
    s.doc(s.text(2000), "Credit note for contributions, uploaders or thanks. This text does not create profile links."),
  ),
};
export const CreatorCredits = s.object(creatorFields);
export type CreatorCredits = Infer<typeof CreatorCredits>;

type Bindings = Pick<CityView, "seatDids">;

export function creatorMatches(creator: readonly Creator[] | undefined, did: string, city: Bindings): boolean {
  const target = resolveCityDid(city, did);
  return !!target && !!creator?.some((p) => p.did !== undefined && resolveCityDid(city, p.did) === target);
}

export function resolvedCreators(creator: readonly Creator[] | undefined, city: Bindings): readonly Creator[] {
  const seen = new Set<string>();
  const result: Creator[] = [];
  for (const person of creator ?? []) {
    if (!person.did) {
      result.push(person);
      continue;
    }
    const did = resolveCityDid(city, person.did);
    if (seen.has(did)) continue;
    seen.add(did);
    result.push(did === person.did ? person : { ...person, did, name: person.name ?? person.did });
  }
  return result;
}
