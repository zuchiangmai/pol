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

export const CREATOR_ROLES = ["speaker", "editor", "author"] as const;
export type CreatorRole = (typeof CREATOR_ROLES)[number];
export type CreatorRoleKind = CreatorRole | "other";

export const CREATOR_ROLE_LABELS: Readonly<Record<CreatorRole, "Speaker" | "Editor" | "Author">> = {
  speaker: "Speaker",
  editor: "Editor",
  author: "Author",
};

const EDITOR_ROLE_PATTERN =
  /(?:整理|编辑|編輯|编校|編校|笔录|筆錄|记录|記錄|校对|校對|汇编|彙編|改编|改編|摘编|统稿|editor|editing|edited\s+by|compiler|compiled(?:\s+by)?|adapter|adapted|scribe|transcript|note[\s-]*taker|recap)/iu;
const SPEAKER_ROLE_PATTERN =
  /(?:原讲者|主讲|主講|讲者|講者|演讲|演講|分享|嘉宾|嘉賓|口述|对谈|對談|speaker|presenter|lecturer|panelist|keynote|talk\s+by)/iu;
const AUTHOR_ROLE_PATTERN =
  /^(?:作者|撰文|撰写|撰稿|执笔|執筆|著者|原著|写作|寫作|原创|原創|文|author|authors|writer|writing|written\s+by|by|text\s+by)$/iu;
const LEGACY_COMPILER_PATTERN = /^(?:compiler|compiled(?:\s+by)?)$/iu;

export function classifyCreatorRole(roleName: string | undefined, defaultRole: CreatorRoleKind = "author"): CreatorRoleKind {
  const raw = roleName?.trim() ?? "";
  if (!raw) return defaultRole;
  if (EDITOR_ROLE_PATTERN.test(raw)) return "editor";
  if (SPEAKER_ROLE_PATTERN.test(raw)) return "speaker";
  if (AUTHOR_ROLE_PATTERN.test(raw)) return "author";
  return "other";
}

export function normalizeCreatorRoleLabel(roleName: string | undefined, defaultRole?: CreatorRole): string | undefined {
  const raw = roleName?.trim() ?? "";
  if (!raw) return defaultRole ? CREATOR_ROLE_LABELS[defaultRole] : undefined;
  const classified = classifyCreatorRole(raw);
  if (classified === "other") return raw;
  return CREATOR_ROLE_LABELS[classified];
}

export function normalizeLegacyCompilerRole(roleName: string | undefined): string | undefined {
  const raw = roleName?.trim();
  if (!raw) return roleName;
  return LEGACY_COMPILER_PATTERN.test(raw) ? CREATOR_ROLE_LABELS.editor : roleName;
}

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

export interface CityCreditScope extends Pick<CityView, "seatDids"> {
  readonly did?: string | undefined;
  readonly label?: string | undefined;
  readonly names?: readonly (string | undefined)[] | undefined;
}

function compactCityCreditToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_.-]+/g, "");
}

function cityNameTokens(city: CityCreditScope): Set<string> {
  const tokens = new Set<string>();
  const add = (raw: string | undefined) => {
    if (!raw) return;
    const token = compactCityCreditToken(raw);
    if (!token) return;
    tokens.add(token);
    if (token.startsWith("zuzalu") && token.length > 6) {
      tokens.add(`zu${token.slice(6)}`);
    } else if (token.startsWith("zu") && !token.startsWith("zuzalu") && token.length > 2) {
      tokens.add(`zuzalu${token.slice(2)}`);
    }
  };
  add(city.label);
  for (const name of city.names ?? []) add(name);
  return tokens;
}

export function isCitySelfCredit(person: Creator, city: CityCreditScope): boolean {
  const cityDid = city.did?.trim();
  if (person.did !== undefined) {
    const trimmed = person.did.trim();
    if (trimmed !== "") {
      return Boolean(cityDid && resolveCityDid(city, trimmed) === cityDid);
    }
  }
  if (!person.name) return false;
  const tokens = cityNameTokens(city);
  if (tokens.size === 0) return false;
  return tokens.has(compactCityCreditToken(person.name));
}

export function withoutCityCreators(creator: readonly Creator[] | undefined, city: CityCreditScope): readonly Creator[] | undefined {
  if (!creator?.length) return undefined;
  const filtered = creator.filter((person) => !isCitySelfCredit(person, city));
  return filtered.length > 0 ? filtered : undefined;
}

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
