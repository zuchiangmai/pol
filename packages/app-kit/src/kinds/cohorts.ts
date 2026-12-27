import type { AppServices } from "@pol/contract/app";
import { type CityView, resolveCityDid } from "@pol/contract/city";
import { compareCid } from "@pol/contract/projection";
import type { Source } from "@pol/contract/source";
import { fromHex, fromMultikey, publicKeyOf, signBytes, toHex, toMultikey, utf8, verify } from "@pol/zu";
import { type Item, record } from "../record.ts";
import { type Infer, type Schema, s } from "../schema.ts";
import { type CancellableSleep, startCancellableSleep } from "../service-client.ts";
import { type FileRef, FileRefSchema, type Happening, ref } from "./events.ts";

/** Built-in city role atoms available in every city without extra records. */
export type CityAtomId = "city:member" | "city:resident" | "city:curator" | "city:coordinator" | "city:builder";

/** Atomic predicate identifier in a cohort expression: a city role, an issued role, a named permission, or a verified activity fact. */
export type CohortAtomId = CityAtomId | `badge:${string}` | `permission:${string}` | `fact:${string}:${string}`;

/** Set-algebra expression over city roles, delegated badges, verified facts, and named cohorts. */
export type CohortExpr =
  | { readonly op: "atom"; readonly id: CohortAtomId }
  | { readonly op: "ref"; readonly cohort: string }
  | { readonly op: "all"; readonly of: readonly CohortExpr[] }
  | { readonly op: "any"; readonly of: readonly CohortExpr[] }
  | { readonly op: "diff"; readonly base: CohortExpr; readonly exclude: CohortExpr };

const ATOM_RE = /^(city:(member|resident|curator|coordinator|builder)|badge:[a-z0-9][a-z0-9-]{0,63}|fact:[a-z0-9-]+:[a-z0-9_.:~-]{1,160})$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_EXPR_DEPTH = 6;
const MAX_EXPR_BRANCH = 16;
const MAX_DELEGATION_PASSES = 4;

/** Prefix used by room QR check-in tokens carrying a space's local Ed25519 check-in seed. */
export const VENUE_TOKEN_PREFIX = "zsp1:";

const isObj = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Maximum size of a city-local permission name. */
export const MAX_ROLE_PERMISSION_LENGTH = 64;

/** Trim and collapse whitespace while preserving case and spelling. */
export function normalizeRolePermission(value: string): string {
  return value.trim().replace(/\s+/gu, " ");
}

/** A canonical name cannot introduce another atom namespace. */
export function isRolePermission(value: string): boolean {
  return (
    value.length <= MAX_ROLE_PERMISSION_LENGTH &&
    /^[\p{L}\p{N}][\p{L}\p{N}\p{M}._ /-]*$/u.test(value) &&
    value === normalizeRolePermission(value)
  );
}

/** Whether `value` is a valid `CohortAtomId` string. */
export function isCohortAtomId(value: unknown): value is CohortAtomId {
  return typeof value === "string" && (ATOM_RE.test(value) || (value.startsWith("permission:") && isRolePermission(value.slice(11))));
}

/** Schema validating `CohortAtomId`. */
export const CohortAtomSchema: Schema<CohortAtomId> = {
  is: isCohortAtomId,
};

function checkCohortExpr(value: unknown, depth: number): value is CohortExpr {
  if (depth > MAX_EXPR_DEPTH || !isObj(value)) return false;
  const op = value.op;
  if (op === "atom") {
    return isCohortAtomId(value.id);
  }
  if (op === "ref") {
    return typeof value.cohort === "string" && SLUG_RE.test(value.cohort);
  }
  if (op === "all" || op === "any") {
    return (
      Array.isArray(value.of) &&
      value.of.length >= 1 &&
      value.of.length <= MAX_EXPR_BRANCH &&
      value.of.every((child) => checkCohortExpr(child, depth + 1))
    );
  }
  if (op === "diff") {
    return checkCohortExpr(value.base, depth + 1) && checkCohortExpr(value.exclude, depth + 1);
  }
  return false;
}

/** Schema validating recursive `CohortExpr` ASTs up to bounded depth and branching factor. */
export const CohortExprSchema: Schema<CohortExpr> = {
  is: (value): value is CohortExpr => checkCohortExpr(value, 0),
};

/** Default badge issuer cohort when a badge definition omits an explicit `issuer` rule. */
export const DEFAULT_BADGE_ISSUER: CohortExpr = {
  op: "any",
  of: [
    { op: "atom", id: "city:coordinator" },
    { op: "atom", id: "city:curator" },
  ],
};

const BadgeDefBody = s.object({
  title: s.text(80),
  about: s.optional(s.string(300)),
  issuer: s.optional(CohortExprSchema),
  includes: s.optional(s.array(s.text(64))),
  permissions: s.optional(s.array(s.text(MAX_ROLE_PERMISSION_LENGTH))),
  off: s.optional(s.boolean()),
});
/** Record body schema for a city badge definition (`id/badge`, keyed by badge slug). */
export type BadgeDefBody = Infer<typeof BadgeDefBody>;

const BadgeGrantBody = s.object({
  badge: s.text(64),
  subject: s.text(200),
  active: s.boolean(),
  note: s.optional(s.string(240)),
  expiresAt: s.optional(s.int()),
});
/** Record body schema for granting or revoking a badge (`id/grant`, keyed by `${badge}~${subject}`). */
export type BadgeGrantBody = Infer<typeof BadgeGrantBody>;

export function badgeGrantExpiry(
  records: Source<{ readonly grants: readonly Item<BadgeGrantBody>[] }>,
  clock: AppServices["clock"],
): Source<number> {
  let previous: readonly Item<BadgeGrantBody>[] | undefined;
  let next = Infinity;
  const getSnapshot = () => {
    const { grants } = records.getSnapshot();
    const now = clock.now();
    if (grants !== previous || now >= next) {
      previous = grants;
      next = Infinity;
      for (const { body } of grants) {
        const at = body.expiresAt;
        if (body.active && at !== undefined && at > now && at < next) next = at;
      }
    }
    return next;
  };
  return {
    getSnapshot,
    subscribe(listener) {
      let sleep: CancellableSleep | undefined;
      let due = getSnapshot();
      const update = () => {
        const before = due;
        due = getSnapshot();
        sleep?.cancel();
        if (Number.isFinite(due)) {
          const timer = startCancellableSleep(clock, due - clock.now());
          sleep = timer;
          void timer.promise.then((elapsed) => {
            if (elapsed && sleep === timer) update();
          });
        }
        if (before !== due) listener();
      };
      const stop = records.subscribe(update);
      update();
      return () => {
        stop();
        sleep?.cancel();
        sleep = undefined;
      };
    },
  };
}

const CohortDefBody = s.object({
  title: s.text(80),
  about: s.optional(s.string(300)),
  expr: CohortExprSchema,
  off: s.optional(s.boolean()),
});
/** Record body schema for a reusable named cohort (`id/cohort`, keyed by cohort slug). */
export type CohortDefBody = Infer<typeof CohortDefBody>;

/** Signed badge definition record type (`id/badge`). */
export const BadgeDefs = record("id/badge", BadgeDefBody);

/** Signed badge grant or revocation record type (`id/grant`). */
export const BadgeGrants = record("id/grant", BadgeGrantBody);

/** Office-signed reusable cohort definition record type (`id/cohort`). */
export const CohortDefs = record("id/cohort", CohortDefBody);

const PoapDropFactBody = s.object({
  title: s.string(80),
  event: s.optional(s.string(200)),
  image: s.optional(FileRefSchema),
  mode: s.optional(s.oneOf("checkin", "secret", "manual")),
  secret: s.optional(s.string(64)),
  active: s.optional(s.boolean()),
});
/** Minimal `poap/drop` body shape needed to verify POAP ownership facts without cross-plugin coupling. */
export type PoapDropFactBody = Infer<typeof PoapDropFactBody>;

const PoapClaimFactBody = s.object({
  code: s.optional(s.string(64)),
});
/** Minimal `poap/claim` body shape needed to verify POAP ownership facts. */
export type PoapClaimFactBody = Infer<typeof PoapClaimFactBody>;

const PoapGrantFactBody = s.object({
  drop: s.string(200),
  who: s.string(200),
  ok: s.boolean(),
});
/** Minimal `poap/grant` body shape needed to verify POAP airdrops and revocations. */
export type PoapGrantFactBody = Infer<typeof PoapGrantFactBody>;

/** Record reader for `poap/drop` when folding verified POAP facts. */
export const PoapDropFacts = record("poap/drop", PoapDropFactBody);

/** Record reader for `poap/claim` when folding verified POAP facts. */
export const PoapClaimFacts = record("poap/claim", PoapClaimFactBody);

/** Record reader for `poap/grant` when folding verified POAP facts. */
export const PoapGrantFacts = record("poap/grant", PoapGrantFactBody);

/** One active holder entry folded for a city badge. */
export interface FoldedBadgeHolder {
  readonly subject: string;
  readonly by: string;
  readonly at: number;
  readonly note: string;
  readonly expiresAt?: number;
  readonly pending: boolean;
}

/** One active badge definition together with its verified holders after folding `id/badge` and `id/grant`. */
export interface FoldedBadge {
  readonly slug: string;
  readonly title: string;
  readonly about: string;
  readonly issuer: CohortExpr;
  readonly by: string;
  readonly at: number;
  readonly pending: boolean;
  /** Only these direct grants are individually revocable on this role. */
  readonly holders: readonly FoldedBadgeHolder[];
  /** Original links retained on unrelated edits while a child is still syncing. */
  readonly declaredIncludes?: readonly string[];
  readonly includes?: readonly string[];
  readonly parents?: readonly string[];
  readonly permissions?: readonly string[];
  /** Direct and inherited members, with seats resolved and duplicates removed. */
  readonly members?: readonly string[];
  /** Direct permissions plus permissions passed down from all parents. */
  readonly effectivePermissions?: readonly string[];
}

/** Summary of a verified POAP drop available as a `fact:poap:<id>` credential option. */
export interface FoldedPoapOption {
  readonly id: string;
  readonly title: string;
  readonly image?: FileRef;
  readonly holders: ReadonlySet<string>;
}

/** One active reusable named cohort folded from `id/cohort`. */
export interface FoldedCohort {
  readonly slug: string;
  readonly title: string;
  readonly about: string;
  readonly expr: CohortExpr;
  readonly by: string;
  readonly at: number;
  readonly pending: boolean;
}

/** Folded city cohort state: known atoms, per-person verified atoms, active badges, named cohorts, and POAP options. */
export interface FoldedCohorts {
  readonly city: CityView;
  readonly knownAtoms: ReadonlySet<string>;
  readonly atomsByPerson: ReadonlyMap<string, ReadonlySet<string>>;
  readonly badges: readonly FoldedBadge[];
  readonly retiredRoleSlugs?: ReadonlySet<string>;
  readonly cohorts: ReadonlyMap<string, CohortExpr>;
  readonly cohortTitles: ReadonlyMap<string, string>;
  readonly cohortList?: readonly FoldedCohort[];
  readonly poaps: readonly FoldedPoapOption[];
}

const BUILTIN_CITY_ATOMS: readonly CityAtomId[] = ["city:member", "city:resident", "city:curator", "city:coordinator", "city:builder"];

function newer<T>(a: Item<T>, b: Item<T>): boolean {
  return a.at > b.at || (a.at === b.at && compareCid(a.cid, b.cid) > 0);
}

/** Canonical `id/grant` record key for `(badge, subject)`. */
export function badgeGrantKey(badge: string, subject: string): string {
  return `${badge.trim()}~${subject.trim()}`;
}

/** Normalizes a human title or identifier into a clean lowercase slug for `id/badge` or `id/cohort`. */
export function cohortSlugOf(raw: string, fallbackPrefix = "role"): string {
  const ascii = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  if (ascii && SLUG_RE.test(ascii)) return ascii;
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    h = Math.imul(h ^ raw.charCodeAt(i), 0x01000193) >>> 0;
  }
  return `${fallbackPrefix}-${h.toString(16).padStart(8, "0")}`;
}

/**
 * Polarity-monotone set-algebra evaluator over `CohortExpr`.
 * Unknown atoms and undefined or cyclic cohort references fail closed: `false` in positive polarity (`1`) and `true`
 * in negative polarity (`-1`, inside `diff.exclude`), guaranteeing under-approximation for every nested `diff`.
 */
export function evalCohort(
  expr: CohortExpr,
  knownAtoms: ReadonlySet<string>,
  personAtoms: ReadonlySet<string>,
  cohorts: ReadonlyMap<string, CohortExpr> = new Map(),
  polarity: 1 | -1 = 1,
  seen: ReadonlySet<string> = new Set(),
): boolean {
  if (expr.op === "atom") {
    if (!knownAtoms.has(expr.id)) return polarity === -1;
    return personAtoms.has(expr.id);
  }
  if (expr.op === "ref") {
    const target = cohorts.get(expr.cohort);
    if (!target || seen.has(expr.cohort)) return polarity === -1;
    const nextSeen = new Set(seen);
    nextSeen.add(expr.cohort);
    return evalCohort(target, knownAtoms, personAtoms, cohorts, polarity, nextSeen);
  }
  if (expr.op === "all") {
    return expr.of.every((child) => evalCohort(child, knownAtoms, personAtoms, cohorts, polarity, seen));
  }
  if (expr.op === "any") {
    return expr.of.some((child) => evalCohort(child, knownAtoms, personAtoms, cohorts, polarity, seen));
  }
  const opposite: 1 | -1 = polarity === 1 ? -1 : 1;
  return (
    evalCohort(expr.base, knownAtoms, personAtoms, cohorts, polarity, seen) &&
    !evalCohort(expr.exclude, knownAtoms, personAtoms, cohorts, opposite, seen)
  );
}

/** Base city role atoms held by `person` in `city` even before any badge or fact records are present. */
export function baseCityAtomsFor(city: CityView, person: string): Set<string> {
  const set = new Set<string>();
  if (!person) return set;
  set.add("city:member");
  const isCoord = city.holders.coordinator.includes(person);
  const isCurator = city.holders.curator.includes(person);
  const isInviter = city.holders.inviter.includes(person);
  const isResident = city.residents.includes(person) || isCoord || isCurator || isInviter || (person === city.me && city.resident);
  if (isResident) set.add("city:resident");
  if (isCurator) set.add("city:curator");
  if (isCoord) set.add("city:coordinator");
  if (isInviter) set.add("city:builder");
  return set;
}

/** Evaluates whether `person` satisfies `expr` against a folded `FoldedCohorts` snapshot. */
export function evalPersonCohort(expr: CohortExpr, folded: FoldedCohorts, person: string | undefined): boolean {
  if (!person) return false;
  const resolved = resolveCityDid(folded.city, person);
  const atoms = folded.atomsByPerson.get(resolved) ?? baseCityAtomsFor(folded.city, resolved);
  return evalCohort(expr, folded.knownAtoms, atoms, folded.cohorts, 1);
}

/** City officers can define roles and rules. A permission name never grants an office. */
export function canManageRoles(city: CityView, person: string | undefined): boolean {
  if (!person) return false;
  const did = resolveCityDid(city, person);
  return city.holders.coordinator.includes(did) || city.holders.curator.includes(did);
}

/** All named permissions available to a person in this city snapshot. */
export function rolePermissionsFor(folded: FoldedCohorts, person: string): string[] {
  const atoms = folded.atomsByPerson.get(resolveCityDid(folded.city, person));
  return [...(atoms ?? [])]
    .filter((id) => id.startsWith("permission:"))
    .map((id) => id.slice(11))
    .sort();
}

/** Whether `person` is authorized to issue or revoke `badge` in `folded`. */
export function canIssueBadge(badge: Pick<FoldedBadge, "issuer">, folded: FoldedCohorts, person: string | undefined): boolean {
  if (!person) return false;
  const resolved = resolveCityDid(folded.city, person);
  if (folded.city.holders.coordinator.includes(resolved)) return true;
  return evalPersonCohort(badge.issuer, folded, resolved);
}

function reachable(links: ReadonlyMap<string, readonly string[]>, from: readonly string[]): Set<string> {
  const found = new Set(from);
  for (const id of found) {
    for (const next of links.get(id) ?? []) found.add(next);
  }
  return found;
}

/** Avoid reusing retired role slugs. Callers handle active roles. */
export function newRoleSlug(folded: FoldedCohorts | null | undefined, slug: string): string {
  const retired = folded?.retiredRoleSlugs;
  if (!retired?.has(slug)) return slug;
  const used = new Set(folded?.badges.map((b) => b.slug));
  for (let index = 2; ; index++) {
    const suffix = `-${index}`;
    const candidate = slug.slice(0, 64 - suffix.length) + suffix;
    if (!retired.has(candidate) && !used.has(candidate)) return candidate;
  }
}

/** True if any proposed child already contains this role, directly or through other roles. */
export function roleIncludesCycle(badges: readonly FoldedBadge[], slug: string, includes: readonly string[]): boolean {
  return reachable(new Map(badges.map((b) => [b.slug, b.declaredIncludes ?? b.includes ?? []])), includes).has(slug);
}

function roleGraph(defs: ReadonlyMap<string, Item<BadgeDefBody>>, knownAtoms: Set<string>) {
  const children = new Map<string, string[]>();
  const parents = new Map<string, string[]>();
  const permissions = new Map<string, string[]>();
  for (const [slug, { body }] of defs) {
    if (body.off) continue;
    knownAtoms.add(`badge:${slug}`);
    parents.set(slug, []);
    children.set(slug, [...new Set(body.includes)].sort());
    const names = [...new Set(body.permissions)].filter(isRolePermission).sort();
    permissions.set(slug, names);
    for (const name of names) knownAtoms.add(`permission:${name}`);
  }
  const includes = new Map<string, string[]>();
  for (const [slug, links] of children) {
    const valid = links.filter((id) => parents.has(id) && !reachable(children, [id]).has(slug));
    includes.set(slug, valid);
    for (const child of valid) parents.get(child)?.push(slug);
  }
  const roles = new Map<
    string,
    { includes: string[]; parents: string[]; permissions: string[]; effectivePermissions: string[]; atoms: string[] }
  >();
  for (const [slug, direct] of parents) {
    const ancestors = [...reachable(parents, [slug])];
    const effectivePermissions = [...new Set(ancestors.flatMap((id) => permissions.get(id) ?? []))].sort();
    roles.set(slug, {
      includes: includes.get(slug) ?? [],
      parents: direct.sort(),
      permissions: permissions.get(slug) ?? [],
      effectivePermissions,
      atoms: [...ancestors.map((id) => `badge:${id}`), ...effectivePermissions.map((name) => `permission:${name}`)],
    });
  }
  return roles;
}

/** Inputs accepted by `foldCohorts`. */
export interface FoldCohortsInput {
  readonly badges?: readonly Item<BadgeDefBody>[];
  readonly grants?: readonly Item<BadgeGrantBody>[];
  readonly cohorts?: readonly Item<CohortDefBody>[];
  readonly poapDrops?: readonly Item<PoapDropFactBody>[];
  readonly poapClaims?: readonly Item<PoapClaimFactBody>[];
  readonly poapGrants?: readonly Item<PoapGrantFactBody>[];
  readonly events?: readonly Happening[];
  readonly cooldownUsers?: ReadonlySet<string>;
  readonly now?: number;
}

const normSecret = (s: string): string => s.trim().toLowerCase();

/** Pure order-invariant fold of badges, delegated badge grants, named cohorts, and verified POAP/event/cooldown facts. */
export function foldCohorts(city: CityView, input: FoldCohortsInput = {}): FoldedCohorts {
  const officers = new Set([...city.holders.coordinator, ...city.holders.curator]);
  const coordinators = new Set(city.holders.coordinator);
  const residents = new Set(city.residents);

  const knownAtoms = new Set<string>([...BUILTIN_CITY_ATOMS, "fact:spaces:cooldown", "fact:poap:any", "fact:events:attended:any"]);
  const mutableAtoms = new Map<string, Set<string>>();
  const ensurePerson = (did: string): Set<string> => {
    const had = mutableAtoms.get(did);
    if (had) return had;
    const base = baseCityAtomsFor(city, did);
    mutableAtoms.set(did, base);
    return base;
  };

  for (const did of city.residents) ensurePerson(did);
  for (const did of city.holders.coordinator) ensurePerson(did);
  for (const did of city.holders.curator) ensurePerson(did);
  for (const did of city.holders.inviter) ensurePerson(did);
  if (city.me) ensurePerson(city.me);

  for (const did of input.cooldownUsers ?? []) {
    ensurePerson(resolveCityDid(city, did)).add("fact:spaces:cooldown");
  }

  const eventSeen = new Map<string, ReadonlySet<string>>();
  const eventHosts = new Map<string, ReadonlySet<string>>();
  for (const ev of input.events ?? []) {
    knownAtoms.add(`fact:events:attended:${ev.ref}`);
    const seen = new Set((ev.seen ?? []).map((d) => resolveCityDid(city, d)));
    eventSeen.set(ev.ref, seen);
    eventHosts.set(ev.ref, new Set((ev.hosts ?? [ev.host]).map((d) => resolveCityDid(city, d))));
    for (const who of seen) {
      const set = ensurePerson(who);
      set.add(`fact:events:attended:${ev.ref}`);
      set.add("fact:events:attended:any");
    }
  }

  const latestDrop = new Map<string, Item<PoapDropFactBody>>();
  for (const d of input.poapDrops ?? []) {
    const eventRef = d.body.event ?? "";
    const canAuthor = eventRef
      ? coordinators.has(d.by) || (eventHosts.get(eventRef)?.has(d.by) ?? false)
      : coordinators.has(d.by) || residents.has(d.by);
    if (!canAuthor) continue;
    const id = ref(d.by, d.key);
    const had = latestDrop.get(id);
    if (!had || newer(d, had)) latestDrop.set(id, d);
  }

  const claimsByDrop = new Map<string, Item<PoapClaimFactBody>[]>();
  for (const c of input.poapClaims ?? []) {
    const list = claimsByDrop.get(c.key);
    if (list) list.push(c);
    else claimsByDrop.set(c.key, [c]);
  }
  const grantsByDrop = new Map<string, Item<PoapGrantFactBody>[]>();
  for (const g of input.poapGrants ?? []) {
    const list = grantsByDrop.get(g.body.drop);
    if (list) list.push(g);
    else grantsByDrop.set(g.body.drop, [g]);
  }

  const poaps: FoldedPoapOption[] = [];
  const sortedDrops = [...latestDrop.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  for (const [dropId, d] of sortedDrops) {
    if (d.body.active === false) continue;
    knownAtoms.add(`fact:poap:${dropId}`);
    knownAtoms.add(`fact:poap:${d.key}`);
    const eventRef = d.body.event ?? "";
    const mode = d.body.mode ?? (eventRef ? "checkin" : "secret");
    const secret = d.body.secret ?? "";
    const seen = eventRef ? eventSeen.get(eventRef) : undefined;
    const canGrant = (who: string): boolean =>
      eventRef ? coordinators.has(who) || (eventHosts.get(eventRef)?.has(who) ?? false) : who === d.by || coordinators.has(who);

    const holderState = new Map<string, { ok: boolean; at: number; cid: string }>();
    for (const c of claimsByDrop.get(dropId) ?? []) {
      const valid =
        (mode === "checkin" && (seen?.has(c.by) ?? false)) ||
        (mode === "secret" && secret !== "" && normSecret(c.body.code ?? "") === normSecret(secret));
      if (!valid) continue;
      const prev = holderState.get(c.by);
      if (!prev || c.at > prev.at || (c.at === prev.at && compareCid(c.cid, prev.cid) > 0)) {
        holderState.set(c.by, { ok: true, at: c.at, cid: c.cid });
      }
    }
    const validGrants = (grantsByDrop.get(dropId) ?? [])
      .filter((g) => canGrant(g.by))
      .sort((a, b) => (a.at !== b.at ? a.at - b.at : compareCid(a.cid, b.cid)));
    for (const g of validGrants) {
      holderState.set(resolveCityDid(city, g.body.who), { ok: g.body.ok, at: g.at, cid: g.cid });
    }
    const holders = new Set<string>();
    for (const [who, st] of holderState) {
      if (!st.ok) continue;
      holders.add(who);
      const pSet = ensurePerson(who);
      pSet.add(`fact:poap:${dropId}`);
      pSet.add(`fact:poap:${d.key}`);
      pSet.add("fact:poap:any");
    }
    poaps.push({
      id: dropId,
      title: d.body.title.trim() || d.key,
      ...(d.body.image ? { image: d.body.image } : {}),
      holders,
    });
  }

  const latestCohort = new Map<string, Item<CohortDefBody>>();
  for (const c of input.cohorts ?? []) {
    if (!officers.has(c.by) || !SLUG_RE.test(c.key)) continue;
    const had = latestCohort.get(c.key);
    if (!had || newer(c, had)) latestCohort.set(c.key, c);
  }
  const cohorts = new Map<string, CohortExpr>();
  const cohortTitles = new Map<string, string>();
  const cohortList: FoldedCohort[] = [];
  for (const [slug, item] of [...latestCohort.entries()].sort((a, b) => (a[1].at !== b[1].at ? a[1].at - b[1].at : a[0] < b[0] ? -1 : 1))) {
    if (item.body.off === true) continue;
    cohorts.set(slug, item.body.expr);
    cohortTitles.set(slug, item.body.title.trim());
    cohortList.push({
      slug,
      title: item.body.title.trim(),
      about: (item.body.about ?? "").trim(),
      expr: item.body.expr,
      by: item.by,
      at: item.at,
      pending: item.pending,
    });
  }

  const latestOfficerBadge = new Map<string, Item<BadgeDefBody>>();
  for (const b of input.badges ?? []) {
    if (!SLUG_RE.test(b.key)) continue;
    if (!officers.has(b.by)) continue;
    const had = latestOfficerBadge.get(b.key);
    if (!had || newer(b, had)) latestOfficerBadge.set(b.key, b);
  }

  const roles = roleGraph(latestOfficerBadge, knownAtoms);
  const pending = new Map<string, Item<BadgeGrantBody>[]>();
  for (const g of input.grants ?? []) {
    if (!roles.has(g.body.badge)) continue;
    ensurePerson(g.by);
    const subject = resolveCityDid(city, g.body.subject);
    ensurePerson(subject);
    const key = badgeGrantKey(g.body.badge, subject);
    const list = pending.get(key) ?? [];
    list.push(g);
    pending.set(key, list);
  }
  for (const list of pending.values()) list.sort((a, b) => b.at - a.at || compareCid(b.cid, a.cid));

  const activeHoldersByBadge = new Map<string, FoldedBadgeHolder[]>();
  const members = new Map<string, Set<string>>();
  const signers = new Set((input.grants ?? []).map((g) => g.by));
  for (let pass = 0; pass < MAX_DELEGATION_PASSES && pending.size; pass++) {
    const knownBySigner = new Map<string, Set<string>>();
    for (const list of pending.values()) {
      const g = list[0];
      if (!g) continue;
      const subject = resolveCityDid(city, g.body.subject);
      if (!signers.has(subject) || coordinators.has(subject)) continue;
      const known = knownBySigner.get(subject) ?? new Set(knownAtoms);
      for (const atom of roles.get(g.body.badge)?.atoms ?? []) {
        if (!ensurePerson(subject).has(atom)) known.delete(atom);
      }
      knownBySigner.set(subject, known);
    }
    const previousSize = pending.size;
    for (const [key, list] of pending) {
      let waiting = false;
      for (const g of list) {
        const slug = g.body.badge;
        const issuer = latestOfficerBadge.get(slug)?.body.issuer ?? DEFAULT_BADGE_ISSUER;
        const known = knownBySigner.get(g.by) ?? knownAtoms;
        const signer = ensurePerson(g.by);
        if (!coordinators.has(g.by) && !evalCohort(issuer, known, signer, cohorts)) {
          if (known !== knownAtoms && evalCohort(issuer, known, signer, cohorts, -1)) {
            waiting = true;
            break;
          }
          continue;
        }
        if (!g.body.active || (g.body.expiresAt !== undefined && input.now !== undefined && g.body.expiresAt <= input.now)) break;
        const subject = resolveCityDid(city, g.body.subject);
        const holders = activeHoldersByBadge.get(slug) ?? [];
        holders.push({
          subject,
          by: g.by,
          at: g.at,
          note: (g.body.note ?? "").trim(),
          ...(g.body.expiresAt !== undefined ? { expiresAt: g.body.expiresAt } : {}),
          pending: g.pending,
        });
        activeHoldersByBadge.set(slug, holders);
        for (const atom of roles.get(slug)?.atoms ?? []) {
          ensurePerson(subject).add(atom);
          if (!atom.startsWith("badge:")) continue;
          const id = atom.slice(6);
          const people = members.get(id) ?? new Set<string>();
          people.add(subject);
          members.set(id, people);
        }
        break;
      }
      if (!waiting) pending.delete(key);
    }
    if (previousSize === pending.size) break;
  }

  const badges: FoldedBadge[] = [...latestOfficerBadge.entries()]
    .filter(([, item]) => item.body.off !== true)
    .sort((a, b) => (a[1].at !== b[1].at ? a[1].at - b[1].at : a[0] < b[0] ? -1 : 1))
    .map(([slug, item]) => {
      const role = roles.get(slug);
      const holders = (activeHoldersByBadge.get(slug) ?? []).sort((a, b) => (b.at !== a.at ? b.at - a.at : a.subject < b.subject ? -1 : 1));
      return {
        slug,
        title: item.body.title.trim(),
        about: (item.body.about ?? "").trim(),
        issuer: item.body.issuer ?? DEFAULT_BADGE_ISSUER,
        by: item.by,
        at: item.at,
        pending: item.pending,
        holders,
        declaredIncludes: item.body.includes ?? [],
        includes: role?.includes ?? [],
        parents: role?.parents ?? [],
        permissions: role?.permissions ?? [],
        effectivePermissions: role?.effectivePermissions ?? [],
        members: [...(members.get(slug) ?? [])].sort(),
      };
    });

  return {
    city,
    knownAtoms,
    atomsByPerson: mutableAtoms,
    retiredRoleSlugs: new Set([...latestOfficerBadge].filter(([, item]) => item.body.off).map(([slug]) => slug)),
    badges,
    cohorts,
    cohortTitles,
    cohortList,
    poaps,
  };
}

/** Returns a derived `FoldedCohorts` with `fact:spaces:cooldown` added for `cooldownUsers`. */
export function withCooldownUsers(base: FoldedCohorts, cooldownUsers: ReadonlySet<string>): FoldedCohorts {
  if (cooldownUsers.size === 0) return base;
  const nextMap = new Map<string, ReadonlySet<string>>(base.atomsByPerson);
  for (const rawDid of cooldownUsers) {
    const did = resolveCityDid(base.city, rawDid);
    const prev = nextMap.get(did) ?? baseCityAtomsFor(base.city, did);
    if (!prev.has("fact:spaces:cooldown")) {
      const copy = new Set(prev);
      copy.add("fact:spaces:cooldown");
      nextMap.set(did, copy);
    }
  }
  return { ...base, atomsByPerson: nextMap };
}

/** High-level base audience choice for the simplified space booking permission editor. */
export type SimpleAccessGroup = "member" | "resident" | "officer" | "cohort" | "none";

/** Decomposed human-readable space booking access settings backed by a single canonical `CohortExpr`. */
export interface SimpleAccessSpec {
  readonly baseGroup: SimpleAccessGroup;
  readonly needAny: readonly CohortAtomId[];
  readonly pauseCooldown: boolean;
  readonly cohortRef?: string;
}

/** Compiles a `SimpleAccessSpec` into a canonical set-algebra `CohortExpr` (`undefined` when `baseGroup === "none"`). */
export function compileSimpleAccessPolicy(spec: SimpleAccessSpec): CohortExpr | undefined {
  if (spec.baseGroup === "none") return undefined;
  if (spec.baseGroup === "cohort") {
    const slug = (spec.cohortRef ?? "").trim();
    if (!SLUG_RE.test(slug)) return undefined;
    const refExpr: CohortExpr = { op: "ref", cohort: slug };
    return spec.pauseCooldown ? { op: "diff", base: refExpr, exclude: { op: "atom", id: "fact:spaces:cooldown" } } : refExpr;
  }
  const baseExpr: CohortExpr =
    spec.baseGroup === "member"
      ? { op: "atom", id: "city:member" }
      : spec.baseGroup === "resident"
        ? { op: "atom", id: "city:resident" }
        : {
            op: "any",
            of: [
              { op: "atom", id: "city:coordinator" },
              { op: "atom", id: "city:curator" },
            ],
          };
  const uniqueNeed = [...new Set(spec.needAny)].filter((id) => isCohortAtomId(id));
  const core: CohortExpr =
    uniqueNeed.length === 0
      ? baseExpr
      : {
          op: "all",
          of: [
            baseExpr,
            uniqueNeed.length === 1 && uniqueNeed[0] !== undefined
              ? { op: "atom", id: uniqueNeed[0] }
              : { op: "any", of: uniqueNeed.map((id): CohortExpr => ({ op: "atom", id })) },
          ],
        };
  return spec.pauseCooldown ? { op: "diff", base: core, exclude: { op: "atom", id: "fact:spaces:cooldown" } } : core;
}

/** Reads a `CohortExpr` back into `SimpleAccessSpec` for the plain-language permission form. */
export function inspectSimpleAccessPolicy(expr: CohortExpr | undefined): SimpleAccessSpec {
  if (!expr) return { baseGroup: "none", needAny: [], pauseCooldown: false };
  let cur: CohortExpr = expr;
  let pauseCooldown = false;
  if (cur.op === "diff" && cur.exclude.op === "atom" && cur.exclude.id === "fact:spaces:cooldown") {
    pauseCooldown = true;
    cur = cur.base;
  }
  if (cur.op === "ref") {
    return { baseGroup: "cohort", cohortRef: cur.cohort, needAny: [], pauseCooldown };
  }
  const extractBase = (node: CohortExpr): SimpleAccessGroup | null => {
    if (node.op === "atom") {
      if (node.id === "city:member") return "member";
      if (node.id === "city:resident") return "resident";
      if (node.id === "city:coordinator" || node.id === "city:curator") return "officer";
    }
    if (node.op === "any" && node.of.every((c) => c.op === "atom" && (c.id === "city:coordinator" || c.id === "city:curator"))) {
      return "officer";
    }
    return null;
  };
  const directBase = extractBase(cur);
  if (directBase) return { baseGroup: directBase, needAny: [], pauseCooldown };
  if (cur.op === "all" && cur.of.length === 2 && cur.of[0] && cur.of[1]) {
    const base = extractBase(cur.of[0]);
    const req = cur.of[1];
    if (base) {
      if (req.op === "atom") {
        return { baseGroup: base, needAny: [req.id], pauseCooldown };
      }
      if (req.op === "any" && req.of.every((c) => c.op === "atom")) {
        const ids: CohortAtomId[] = [];
        for (const c of req.of) {
          if (c.op === "atom") ids.push(c.id);
        }
        return { baseGroup: base, needAny: ids, pauseCooldown };
      }
    }
  }
  return { baseGroup: "resident", needAny: [], pauseCooldown };
}

/** One selectable term inside the composable cohort builder: either an atomic predicate or a reference to another cohort (`cohort:<slug>`). */
export type CohortTermId = CohortAtomId | `cohort:${string}`;

/** Structured plain-language specification edited by `@pol-market/role` and compiled to `CohortExpr`. */
export interface CohortBuilderSpec {
  readonly baseGroup: "any" | "member" | "resident" | "officer";
  readonly requireAll: readonly CohortTermId[];
  readonly requireAny: readonly CohortTermId[];
  readonly excludeAny: readonly CohortTermId[];
}

function termToExpr(term: CohortTermId): CohortExpr | null {
  if (term.startsWith("cohort:")) {
    const slug = term.slice(7);
    return SLUG_RE.test(slug) ? { op: "ref", cohort: slug } : null;
  }
  return isCohortAtomId(term) ? { op: "atom", id: term } : null;
}

function exprToTerm(expr: CohortExpr): CohortTermId | null {
  if (expr.op === "atom") return expr.id;
  if (expr.op === "ref") return `cohort:${expr.cohort}`;
  return null;
}

/** Compiles a `CohortBuilderSpec` into a valid `CohortExpr` (returns `null` when empty). */
export function compileCohortBuilderSpec(spec: CohortBuilderSpec): CohortExpr | null {
  const parts: CohortExpr[] = [];
  if (spec.baseGroup === "member") {
    parts.push({ op: "atom", id: "city:member" });
  } else if (spec.baseGroup === "resident") {
    parts.push({ op: "atom", id: "city:resident" });
  } else if (spec.baseGroup === "officer") {
    parts.push({
      op: "any",
      of: [
        { op: "atom", id: "city:coordinator" },
        { op: "atom", id: "city:curator" },
      ],
    });
  }
  const seenAll = new Set<string>();
  for (const term of spec.requireAll) {
    if (seenAll.has(term)) continue;
    const expr = termToExpr(term);
    if (expr) {
      seenAll.add(term);
      parts.push(expr);
    }
  }
  const anyExprs: CohortExpr[] = [];
  const seenAny = new Set<string>();
  for (const term of spec.requireAny) {
    if (seenAny.has(term)) continue;
    const expr = termToExpr(term);
    if (expr) {
      seenAny.add(term);
      anyExprs.push(expr);
    }
  }
  if (anyExprs.length === 1 && anyExprs[0]) {
    parts.push(anyExprs[0]);
  } else if (anyExprs.length > 1) {
    parts.push({ op: "any", of: anyExprs });
  }
  if (parts.length === 0) return null;
  const base: CohortExpr = parts.length === 1 && parts[0] ? parts[0] : { op: "all", of: parts };
  const excExprs: CohortExpr[] = [];
  const seenExc = new Set<string>();
  for (const term of spec.excludeAny) {
    if (seenExc.has(term)) continue;
    const expr = termToExpr(term);
    if (expr) {
      seenExc.add(term);
      excExprs.push(expr);
    }
  }
  if (excExprs.length === 0) return base;
  const exclude: CohortExpr = excExprs.length === 1 && excExprs[0] ? excExprs[0] : { op: "any", of: excExprs };
  return { op: "diff", base, exclude };
}

/** Decomposes a `CohortExpr` back into `CohortBuilderSpec` for editing in `@pol-market/role`. */
export function inspectCohortBuilderSpec(expr: CohortExpr | undefined): CohortBuilderSpec {
  if (!expr) return { baseGroup: "resident", requireAll: [], requireAny: [], excludeAny: [] };
  let cur: CohortExpr = expr;
  const excludeAny: CohortTermId[] = [];
  if (cur.op === "diff") {
    const exc = cur.exclude;
    if (exc.op === "any") {
      for (const child of exc.of) {
        const term = exprToTerm(child);
        if (term) excludeAny.push(term);
      }
    } else {
      const term = exprToTerm(exc);
      if (term) excludeAny.push(term);
    }
    cur = cur.base;
  }
  let baseGroup: CohortBuilderSpec["baseGroup"] = "any";
  const requireAll: CohortTermId[] = [];
  const requireAny: CohortTermId[] = [];
  const isOfficerAny = (node: CohortExpr): boolean =>
    node.op === "any" &&
    node.of.length === 2 &&
    node.of.every((c) => c.op === "atom" && (c.id === "city:coordinator" || c.id === "city:curator"));
  const clauses: readonly CohortExpr[] = cur.op === "all" ? cur.of : [cur];
  for (const clause of clauses) {
    if (baseGroup === "any" && clause.op === "atom" && clause.id === "city:member") {
      baseGroup = "member";
      continue;
    }
    if (baseGroup === "any" && clause.op === "atom" && clause.id === "city:resident") {
      baseGroup = "resident";
      continue;
    }
    if (baseGroup === "any" && isOfficerAny(clause)) {
      baseGroup = "officer";
      continue;
    }
    if (clause.op === "any") {
      for (const child of clause.of) {
        const term = exprToTerm(child);
        if (term && !requireAny.includes(term)) requireAny.push(term);
      }
      continue;
    }
    const term = exprToTerm(clause);
    if (term && !requireAll.includes(term)) requireAll.push(term);
  }
  return { baseGroup, requireAll, requireAny, excludeAny };
}

function checkinMessageBytes(input: {
  readonly city: string;
  readonly space: string;
  readonly holdId: string;
  readonly by: string;
  readonly at: number;
}): Uint8Array {
  return utf8(`space-checkin:v1|${input.city}|${input.space}|${input.holdId}|${input.by}|${input.at}`);
}

/** Derives the Ed25519 multikey (`z6Mk...`) published on `space/item.checkinPub` from a 32-byte venue seed. */
export function deriveVenueCheckinPub(seed32: Uint8Array): string {
  if (seed32.length !== 32) throw new Error("venue check-in seed must be 32 bytes");
  return toMultikey(publicKeyOf(seed32));
}

/** Encodes a 32-byte venue check-in seed as lowercase hex for encrypted device-local storage. */
export function venueSeedHex(seed32: Uint8Array): string {
  if (seed32.length !== 32) throw new Error("venue check-in seed must be 32 bytes");
  return toHex(seed32);
}

/** Formats a physical venue QR check-in code (`zsp1:<spaceId>:<seedHex>`). */
export function formatVenueQrToken(spaceId: string, seed32: Uint8Array): string {
  if (seed32.length !== 32) throw new Error("venue check-in seed must be 32 bytes");
  return `${VENUE_TOKEN_PREFIX}${spaceId}:${toHex(seed32)}`;
}

/** Parses a scanned or pasted venue QR check-in token (`zsp1:<spaceId>:<seedHex>` or raw 64-char hex seed). */
export function parseVenueQrToken(token: string, expectedSpaceId?: string): Uint8Array | null {
  const clean = token.trim();
  let hex = clean;
  if (clean.startsWith(VENUE_TOKEN_PREFIX)) {
    const rest = clean.slice(VENUE_TOKEN_PREFIX.length);
    const sep = rest.lastIndexOf(":");
    if (sep <= 0) return null;
    const spacePart = rest.slice(0, sep);
    if (expectedSpaceId && spacePart !== expectedSpaceId) return null;
    hex = rest.slice(sep + 1);
  }
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) return null;
  try {
    const bytes = fromHex(hex);
    return bytes.length === 32 ? bytes : null;
  } catch {
    return null;
  }
}

/** Signs a replay-bound `space/checkin` proof (`128` hex chars) proving physical access to the venue QR seed. */
export function signSpaceCheckinProof(
  seed32: Uint8Array,
  input: { readonly city: string; readonly space: string; readonly holdId: string; readonly by: string; readonly at: number },
): string {
  if (seed32.length !== 32) throw new Error("venue check-in seed must be 32 bytes");
  return toHex(signBytes(seed32, checkinMessageBytes(input)));
}

/** Verifies a `space/checkin` Ed25519 `proof` against `space.checkinPub` and the hold's exact `(city, space, holdId, by, at)`. */
export function verifySpaceCheckinProof(
  checkinPub: string | undefined,
  input: { readonly city: string; readonly space: string; readonly holdId: string; readonly by: string; readonly at: number },
  proofHex: string | undefined,
): boolean {
  if (!checkinPub || !proofHex || !/^[0-9a-fA-F]{128}$/.test(proofHex)) return false;
  try {
    const pub = fromMultikey(checkinPub);
    const sig = fromHex(proofHex);
    return verify(pub, checkinMessageBytes(input), sig);
  } catch {
    return false;
  }
}
