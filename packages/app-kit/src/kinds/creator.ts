import { type CityView, resolveCityDid } from "@pol/contract/city";
import { Cid, DRISL, isAcceptedDid, seatOfDid } from "@pol/zu";
import { type Infer, type ObjectSchema, type Schema, s } from "../schema.ts";

const identityFields = {
  did: s.optional(s.text(512)),
  name: s.optional(s.text(160)),
  type: s.optional(s.oneOf("Person", "Organization")),
  url: s.optional(s.text(2000)),
};

const CreatorShape = s.object({
  ...identityFields,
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

function validIdentity({ did, name, url }: Creator): boolean {
  return !!(name || did) && (!did || isCreatorDid(did)) && (!url || isCreditUrl(url));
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
      if (!validIdentity(person)) return false;
      const key = JSON.stringify([did, name, type, url, roleName]);
      if (seen.has(key)) return false;
      seen.add(key);
    }
    return true;
  },
};

const agentFields = {
  name: s.optional(s.text(160)),
  url: s.optional(s.text(2000)),
  operator: s.optional(s.object(identityFields)),
  model: s.optional(s.text(512)),
  roleName: s.text(160),
  with: s.optional(s.array(s.text(512), MAX_CREATORS * 3)),
};
const AgentShape = s.object(agentFields);
export type AgentContribution = Infer<typeof AgentShape>;
const AgentListShape = s.array(AgentShape, MAX_CREATORS);

function agentKey({ name, url, operator, model, roleName, with: partners }: AgentContribution): string {
  return JSON.stringify([name, url, operator?.did, operator?.name, operator?.type, operator?.url, model, roleName, partners]);
}

export const AgentList: Schema<readonly AgentContribution[]> = {
  ...AgentListShape,
  is(value): value is readonly AgentContribution[] {
    if (!AgentListShape.is(value) || !value.length) return false;
    const seen = new Set<string>();
    for (const entry of value) {
      if (Object.keys(entry).some((key) => !Object.hasOwn(agentFields, key))) return false;
      const { name, url, operator, model, with: partners } = entry;
      if ((!name && !model) || (url && !isCreditUrl(url))) return false;
      if (operator && (!validIdentity(operator) || Object.keys(operator).some((key) => !Object.hasOwn(identityFields, key)))) return false;
      if (partners && (!partners.length || !partners.every(isCreatorDid) || new Set(partners).size !== partners.length)) return false;
      const key = agentKey(entry);
      if (seen.has(key)) return false;
      seen.add(key);
    }
    return true;
  },
};

export const contributionFields = {
  contributor: s.optional(s.doc(CreatorList, "Other people or organizations credited for this work.")),
  agent: s.optional(
    s.doc(AgentList, "One contribution per role and model. Give name or model. Link collaborators by credited DID in with."),
  ),
};

export const collectionCreditFields = {
  ...contributionFields,
  creator: s.optional(
    s.doc(CreatorList, "Creators in credit order. Give each a DID, a reserved DID or a name. Only DIDs link to profiles."),
  ),
  creditText: s.optional(
    s.doc(s.text(2000), "Credit note for contributions, uploaders or thanks. This text does not create profile links."),
  ),
};
export const creatorFields = {
  ...collectionCreditFields,
  translator: s.optional(s.doc(CreatorList, "People or organizations credited with translating this work.")),
};
const CreditShape = s.object(creatorFields);
export type CreatorCredits = Infer<typeof CreditShape>;
export const CreatorCredits = withCreatorChecks(CreditShape);

function creditedDids(credits: CreatorCredits, extra: readonly Creator[]) {
  return new Set(
    [...(credits.creator ?? []), ...(credits.contributor ?? []), ...(credits.translator ?? []), ...extra].map((person) => person.did),
  );
}

export function validAgentCollaborators(credits: CreatorCredits, extra: readonly Creator[] = []): boolean {
  if (!credits.agent) return true;
  const dids = creditedDids(credits, extra);
  return credits.agent.every((a) => !a.with || a.with.every((did) => dids.has(did)));
}

export function withCreatorChecks<T extends CreatorCredits>(
  schema: ObjectSchema<T>,
  extra?: (body: T) => readonly Creator[],
): ObjectSchema<T> {
  return {
    ...schema,
    is: (value): value is T => schema.is(value) && (!value.agent || validAgentCollaborators(value, extra?.(value))),
  };
}

export function pruneAgentCollaborators(
  credits: CreatorCredits,
  extra: readonly Creator[] = [],
  actorBindings?: Readonly<Record<string, string>>,
): CreatorCredits {
  if (!credits.agent) return credits;
  const dids = creditedDids(credits, extra);
  const kept = new Map<string, AgentContribution>();
  for (const { with: partners, ...entry } of credits.agent) {
    const linked = new Set<string>();
    for (const did of partners ?? []) {
      if (dids.has(did)) linked.add(did);
      else {
        const actor = actorBindings?.[did];
        if (actor && extra.some((person) => person.did === actor)) linked.add(actor);
      }
    }
    const next = linked.size ? { ...entry, with: [...linked] } : entry;
    kept.set(agentKey(next), next);
  }
  return { ...credits, agent: [...kept.values()] };
}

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

export interface SanitizeCreatorCreditsOptions {
  readonly extra?: readonly Creator[] | undefined;
  readonly resolveSeats?: boolean | undefined;
  readonly pruneAgents?: boolean | undefined;
}

function sanitizeCreatorList(
  list: readonly Creator[] | undefined,
  city?: CityCreditScope,
  resolveSeats = false,
): readonly Creator[] | undefined {
  if (!list?.length) return undefined;
  const out: Creator[] = [];
  const seen = new Set<string>();
  for (const person of list) {
    const rawDid = person.did?.trim();
    const resolvedDid = rawDid ? (city ? resolveCityDid(city, rawDid) : rawDid) : undefined;
    const keptDid = resolveSeats ? resolvedDid : rawDid;
    const role = normalizeLegacyCompilerRole(person.roleName);
    const next: Creator = {
      ...(keptDid ? { did: keptDid } : {}),
      ...(person.name !== undefined ? { name: person.name } : {}),
      ...(person.type !== undefined ? { type: person.type } : {}),
      ...(person.url !== undefined ? { url: person.url } : {}),
      ...(role !== undefined ? { roleName: role } : {}),
    };
    if (city && isCitySelfCredit(next, city)) continue;
    const key = JSON.stringify([resolvedDid, resolvedDid ? undefined : next.name, next.type, next.url, next.roleName]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(next);
  }
  return out.length > 0 ? out : undefined;
}

export function sanitizeCreatorCredits(
  credits: CreatorCredits,
  city?: CityCreditScope,
  options?: SanitizeCreatorCreditsOptions,
): CreatorCredits {
  const resolveSeats = options?.resolveSeats === true;
  const creator = sanitizeCreatorList(credits.creator, city, resolveSeats);
  const contributor = sanitizeCreatorList(credits.contributor, city, resolveSeats);
  const translator = sanitizeCreatorList(credits.translator, city, resolveSeats);
  const creditText = credits.creditText?.trim();
  const base: CreatorCredits = {
    ...(creator ? { creator } : {}),
    ...(creditText ? { creditText } : {}),
    ...(contributor ? { contributor } : {}),
    ...(translator ? { translator } : {}),
    ...(credits.agent ? { agent: credits.agent } : {}),
  };
  if (options?.pruneAgents === false) return base;
  return pruneAgentCollaborators(base, options?.extra ?? [], city?.seatDids);
}

export function creatorMatches(creator: readonly Creator[] | undefined, did: string, city: Bindings): boolean {
  const target = resolveCityDid(city, did);
  return !!target && !!creator?.some((p) => p.did !== undefined && resolveCityDid(city, p.did) === target);
}

export function resolvedCreators(creator: readonly Creator[] | undefined, city?: CityCreditScope): readonly Creator[] {
  const seen = new Set<string>();
  const result: Creator[] = [];
  const filterCity = Boolean(city && (city.did || city.label || city.names?.length));
  for (const person of creator ?? []) {
    if (!person.did) {
      if (filterCity && city && isCitySelfCredit(person, city)) continue;
      result.push(person);
      continue;
    }
    const did = city ? resolveCityDid(city, person.did) : person.did;
    const resolved = did === person.did ? person : { ...person, did, name: person.name ?? person.did };
    if (filterCity && city && isCitySelfCredit(resolved, city)) continue;
    if (seen.has(did)) continue;
    seen.add(did);
    result.push(resolved);
  }
  return result;
}
