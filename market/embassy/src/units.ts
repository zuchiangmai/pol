import {
  assignable,
  compareCid,
  draftMap,
  EMPTY_PATHS,
  Events,
  entriesOf,
  type FoldDraft,
  GARDEN_REVOKE_TYPE,
  type HeldRecord,
  handlesOf,
  isReading,
  latest,
  type Paths,
  Reviews,
  reservedNameOf,
  retractPath,
  retractRecordsAtPath,
  revokedAtOf,
  type Seat,
  seatLinkOf,
  seatsOf,
  type Unit,
} from "@pol/app-kit";
import { cardOf } from "@pol/contract/city";
import { QUOTA_GRANT_TYPE } from "@pol/contract/svc/quota";
import {
  grantKey,
  parseSocialEntity,
  parseSocialGrant,
  resolveSocialEntities,
  SOCIAL_ENTITY_TYPE,
  SOCIAL_GRANT_TYPE,
  SOCIAL_PLATFORMS,
  type SocialEntityVersion,
} from "@pol/contract/svc/social";
import { SWITCH_TYPE } from "@pol/contract/svc/switch";
import {
  type Cid,
  cityState,
  type GovernanceRecord,
  type Header,
  hasRole,
  INVITE_TYPE,
  type Invitation,
  orderChain,
  parseInvitation,
  parseRoleBody,
  ROLE_TYPE,
  resolveSeatDid,
  SEAT_STEP_TYPES,
  type SeatStep,
} from "@pol/zu";
import { ASK_TYPE, type Ask, CARD_KEY, CARD_TYPE, type CardRead, changeOf, type KeyChange, KIND_OF, text } from "./card.ts";
import type { InviteVersion } from "./city.ts";
import { APP_TYPES, type AppWord, appIdOf, type Elsewhere, type ReviewWord } from "./elsewhere.ts";
import type { EmbassySocialEntity, EmbassySocialGrant, EmbassyVisitor } from "./model.ts";
import { noteOfRole, type Town } from "./town.ts";

interface PathHeader {
  readonly by: string;
  readonly type: string;
  readonly key: string;
}

interface ParsedCard {
  readonly name: string;
  readonly tagline: string;
  readonly about: string;
  readonly logo: string;
  readonly admit: "" | "open" | "manual";
  readonly listed: boolean;
  readonly asked: number;
  readonly closed: number;
}

type EmbassyLatestEntry =
  | { readonly tag: "invite"; readonly invitation: Invitation; readonly record: HeldRecord }
  | { readonly tag: "claim"; readonly record: HeldRecord }
  | { readonly tag: "card"; readonly card: ParsedCard }
  | { readonly tag: "ask"; readonly ask: Ask }
  | { readonly tag: "event"; readonly ref: string; readonly title: string }
  | { readonly tag: "listing"; readonly id: string; readonly title: string }
  | { readonly tag: "switch"; readonly key: string; readonly switched: Switched }
  | { readonly tag: "grant"; readonly rawCid: Cid; readonly entry: EmbassySocialGrant }
  | { readonly tag: "entity"; readonly version: SocialEntityVersion }
  | { readonly tag: "visitor"; readonly record: HeldRecord };

interface RoleEntry {
  readonly header: Header;
  readonly pending: boolean;
  readonly record: GovernanceRecord;
  readonly note?: string;
}

interface InviteHistoryEntry {
  readonly header: PathHeader;
  readonly version: InviteVersion;
}

interface KeyChangeEntry {
  readonly header: PathHeader;
  readonly pending: boolean;
  readonly change: KeyChange;
}

interface ReviewHistoryEntry {
  readonly header: PathHeader;
  readonly pending: boolean;
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly ok: boolean;
  readonly key: string;
}

interface AppWordEntry {
  readonly header: PathHeader;
  readonly pending: boolean;
  readonly word: AppWord;
}

interface EmbassyState {
  readonly latest: Paths<EmbassyLatestEntry>;
  readonly roles: ReadonlyMap<string, RoleEntry>;
  readonly invites: ReadonlyMap<string, InviteHistoryEntry>;
  readonly keyChanges: ReadonlyMap<string, KeyChangeEntry>;
  readonly reviews: ReadonlyMap<string, ReviewHistoryEntry>;
  readonly appWords: ReadonlyMap<string, AppWordEntry>;
}

interface EmbassySlice {
  readonly town: Town;
  readonly invites: readonly InviteVersion[];
  readonly keys: ReadonlyMap<string, string>;
  readonly card: CardRead;
  readonly keyChanges: readonly KeyChange[];
  readonly elsewhere: Elsewhere;
  readonly switches: ReadonlyMap<string, Switched>;
  readonly socialGrants: readonly EmbassySocialGrant[];
  readonly socialEntities: readonly EmbassySocialEntity[];
  readonly seats: readonly Seat[];
  readonly visitors: readonly EmbassyVisitor[];
  readonly handles: ReadonlyMap<string, string>;
}

interface Switched {
  readonly on: boolean;
  readonly by: string;
  readonly at: number;
}

const EMPTY_STATE: EmbassyState = {
  latest: EMPTY_PATHS,
  roles: new Map(),
  invites: new Map(),
  keyChanges: new Map(),
  reviews: new Map(),
  appWords: new Map(),
};

const APP_DEFAULT = APP_TYPES.default;
const APP_TAKEDOWN = APP_TYPES.takedown;
const APP_LISTING = "app/listing";
const TALK_GRANT_TYPE = "talk/grant";
const SEAT_STEPS: ReadonlySet<string> = new Set(SEAT_STEP_TYPES);
const VISITOR_TYPES: ReadonlySet<string> = new Set([
  "garden/name",
  GARDEN_REVOKE_TYPE,
  "site/card",
  "site/index",
  QUOTA_GRANT_TYPE,
  TALK_GRANT_TYPE,
]);

function isLatestType(type: string): boolean {
  return (
    type === INVITE_TYPE ||
    SEAT_STEPS.has(type) ||
    type === CARD_TYPE ||
    type === ASK_TYPE ||
    type === Events.type ||
    type === APP_LISTING ||
    type === SWITCH_TYPE ||
    type === SOCIAL_GRANT_TYPE ||
    type === SOCIAL_ENTITY_TYPE ||
    VISITOR_TYPES.has(type)
  );
}

function isCityGrantKey(city: string, key: string): boolean {
  const seg = key.split("~")[1];
  return seg !== undefined && grantKey("x", city, "a").split("~")[1] === seg;
}

function isRelevant(city: string, record: HeldRecord): boolean {
  if (record.header.to !== city) return false;
  const { type, by, key } = record.header;
  if (type === ROLE_TYPE || type === INVITE_TYPE || type === ASK_TYPE || type === Reviews.type || type === Events.type) return true;
  if (SEAT_STEPS.has(type) || VISITOR_TYPES.has(type)) return true;
  if (type === APP_DEFAULT || type === APP_TAKEDOWN || type === APP_LISTING) return true;
  if (type === CARD_TYPE && by === city && key === CARD_KEY) return true;
  if (type === "pol/keys" && by === city) return true;
  if (type === SWITCH_TYPE && by === city) return true;
  if (type === SOCIAL_GRANT_TYPE && isCityGrantKey(city, key)) return true;
  if (type === SOCIAL_ENTITY_TYPE) return true;
  return false;
}

function decodeLatestRecord(record: HeldRecord, city: string): EmbassyLatestEntry | undefined {
  const { header, body } = record;
  switch (header.type) {
    case INVITE_TYPE: {
      const invitation = parseInvitation(record.cid, header, body);
      return invitation ? { tag: "invite", invitation, record } : undefined;
    }
    case CARD_TYPE: {
      if (header.by !== city || header.key !== CARD_KEY) return undefined;
      const cardBody = body as Record<string, unknown> | undefined;
      return {
        tag: "card",
        card: {
          name: text(cardBody?.name),
          tagline: text(cardBody?.tagline),
          about: text(cardBody?.about),
          logo: text(cardBody?.logo),
          admit: cardBody?.admit === "open" || cardBody?.admit === "manual" ? cardBody.admit : "",
          listed: cardBody?.listed !== false,
          asked: typeof cardBody?.asked === "number" ? cardBody.asked : 0,
          closed: cardOf(cardBody)?.closed ?? 0,
        },
      };
    }
    case ASK_TYPE: {
      const change = changeOf(body as Record<string, unknown> | undefined);
      if (!change) return undefined;
      return {
        tag: "ask",
        ask: { id: record.cid.toString(), by: header.by, at: Number(header.at), change, pending: record.pending === true },
      };
    }
    case Events.type: {
      if (isReading({ by: header.by, body }, city)) return undefined;
      const item = Events.parse(record);
      return item ? { tag: "event", ref: `${item.by}~${item.key}`, title: item.body.title } : undefined;
    }
    case APP_LISTING: {
      if (typeof body?.name !== "string" || typeof body.title !== "string" || body.name !== header.key) return undefined;
      return { tag: "listing", id: appIdOf(header.by, body.name), title: body.title };
    }
    case SWITCH_TYPE: {
      if (header.by !== city) return undefined;
      const rec = body as Record<string, unknown> | undefined;
      if (typeof rec?.on !== "boolean" || typeof rec.by !== "string") return undefined;
      return { tag: "switch", key: header.key, switched: { on: rec.on, by: rec.by, at: Number(header.at) } };
    }
    case SOCIAL_GRANT_TYPE: {
      if (!body || typeof body !== "object" || Array.isArray(body) || body instanceof Uint8Array) return undefined;
      const parsed = parseSocialGrant(body as Readonly<Record<string, unknown>>);
      if (!parsed || parsed.holder !== city || header.key !== grantKey(parsed.platform, city, parsed.account)) return undefined;
      return {
        tag: "grant",
        rawCid: record.cid,
        entry: {
          key: header.key,
          cid: record.cid.toString(),
          by: header.by,
          at: Number(header.at),
          pending: record.pending === true,
          platform: parsed.platform,
          account: parsed.account,
          ...(parsed.handle !== undefined ? { handle: parsed.handle } : {}),
          ...(parsed.name !== undefined ? { name: parsed.name } : {}),
          shared: parsed.shared,
          members: parsed.members,
          roles: parsed.roles,
        },
      };
    }
    case SOCIAL_ENTITY_TYPE: {
      if (!body || typeof body !== "object" || Array.isArray(body) || body instanceof Uint8Array) return undefined;
      const entity = parseSocialEntity(body as Readonly<Record<string, unknown>>);
      if (!entity) return undefined;
      return {
        tag: "entity",
        version: {
          key: header.key,
          by: header.by,
          at: Number(header.at),
          cid: record.cid.toString(),
          pending: record.pending === true,
          entity,
        },
      };
    }
    default:
      if (SEAT_STEPS.has(header.type)) return { tag: "claim", record };
      return VISITOR_TYPES.has(header.type) ? { tag: "visitor", record } : undefined;
  }
}

function addRole(map: ReadonlyMap<string, RoleEntry>, record: HeldRecord, draft?: FoldDraft): ReadonlyMap<string, RoleEntry> {
  const cid = record.cid.toString();
  const pending = record.pending === true;
  const parsedBody = record.body && parseRoleBody(record.body);
  const note = noteOfRole(record.body);
  const prev = map.get(cid);
  if (prev !== undefined && prev.pending === pending && (prev.record.body !== undefined) === (parsedBody !== undefined)) {
    return map;
  }
  const next = draftMap(map, draft);
  next.set(cid, {
    header: record.header,
    pending,
    record: { cid: record.cid, header: record.header, body: parsedBody },
    ...(note === undefined ? {} : { note }),
  });
  return next;
}

function addInvite(
  map: ReadonlyMap<string, InviteHistoryEntry>,
  record: HeldRecord,
  draft?: FoldDraft,
): ReadonlyMap<string, InviteHistoryEntry> {
  if (seatLinkOf(record.header.key) !== undefined) return map;
  const cid = record.cid.toString();
  const pending = record.pending === true;
  const removed = record.header.body === null || (record.body === undefined && record.header.body === undefined);
  const name = reservedNameOf(record.header.key);
  const until = record.body?.until;
  const prev = map.get(cid);
  if (prev !== undefined && prev.version.pending === pending && prev.version.removed === removed) return map;
  const next = draftMap(map, draft);
  next.set(cid, {
    header: { by: record.header.by, type: record.header.type, key: record.header.key },
    version: {
      cid,
      by: record.header.by,
      key: record.header.key,
      to: record.header.to,
      at: Number(record.header.at),
      removed,
      pending,
      ...(name === undefined ? {} : { name }),
      ...(name !== undefined && typeof until === "number" ? { until } : {}),
    },
  });
  return next;
}

function addKeyChange(
  map: ReadonlyMap<string, KeyChangeEntry>,
  record: HeldRecord,
  draft?: FoldDraft,
): ReadonlyMap<string, KeyChangeEntry> {
  const body = record.body as Record<string, unknown> | undefined;
  if (typeof body?.by !== "string") return map;
  const cid = record.cid.toString();
  const pending = record.pending === true;
  const prev = map.get(cid);
  if (prev !== undefined && prev.pending === pending) return map;
  const next = draftMap(map, draft);
  next.set(cid, {
    header: { by: record.header.by, type: record.header.type, key: record.header.key },
    pending,
    change: {
      id: cid,
      at: Number(record.header.at),
      by: body.by,
      what: KIND_OF[record.header.key] ?? record.header.key,
      on: body.on !== false,
    },
  });
  return next;
}

function addReview(
  map: ReadonlyMap<string, ReviewHistoryEntry>,
  record: HeldRecord,
  draft?: FoldDraft,
): ReadonlyMap<string, ReviewHistoryEntry> {
  const item = Reviews.parse(record);
  if (!item) return map;
  const prev = map.get(item.cid);
  if (prev !== undefined && prev.pending === item.pending) return map;
  const next = draftMap(map, draft);
  next.set(item.cid, {
    header: { by: record.header.by, type: record.header.type, key: record.header.key },
    pending: item.pending,
    id: item.cid,
    by: item.by,
    at: item.at,
    ok: item.body.ok,
    key: item.key,
  });
  return next;
}

function addAppWord(map: ReadonlyMap<string, AppWordEntry>, record: HeldRecord, draft?: FoldDraft): ReadonlyMap<string, AppWordEntry> {
  const { header, body } = record;
  if (!body || typeof body.app !== "string" || typeof body.ok !== "boolean" || body.app !== header.key) return map;
  const cid = record.cid.toString();
  const pending = record.pending === true;
  const prev = map.get(cid);
  if (prev !== undefined && prev.pending === pending) return map;
  const what = header.type === APP_DEFAULT ? "default" : "takedown";
  const next = draftMap(map, draft);
  next.set(cid, {
    header: { by: header.by, type: header.type, key: header.key },
    pending,
    word: { id: cid, by: header.by, at: Number(header.at), what, ok: body.ok, app: body.app, name: "" },
  });
  return next;
}

export function embassyUnit(city: string): Unit<EmbassyState, EmbassySlice> {
  return {
    key: "embassy.records",
    reads: [
      { to: city, type: ROLE_TYPE, all: true },
      { to: city, type: INVITE_TYPE, all: true },
      ...SEAT_STEP_TYPES.map((type) => ({ to: city, type })),
      { by: city, to: city, type: CARD_TYPE, key: CARD_KEY },
      { to: city, type: ASK_TYPE },
      { by: city, to: city, type: "pol/keys", all: true },
      { by: city, to: city, type: SWITCH_TYPE },
      { to: city, type: SOCIAL_GRANT_TYPE },
      { to: city, type: SOCIAL_ENTITY_TYPE },
      { to: city, type: Reviews.type, all: true },
      { to: city, type: Events.type },
      { to: city, type: APP_DEFAULT, all: true },
      { to: city, type: APP_TAKEDOWN, all: true },
      { to: city, type: APP_LISTING },
      { to: city, type: "garden/name" },
      { to: city, type: GARDEN_REVOKE_TYPE },
      { to: city, type: "site/card" },
      { to: city, type: "site/index" },
      { to: city, type: QUOTA_GRANT_TYPE },
      { to: city, type: TALK_GRANT_TYPE },
    ],
    version: 8,
    init: () => EMPTY_STATE,
    apply(state, record, draft) {
      if (!isRelevant(city, record)) return state;
      const { type } = record.header;
      const nextLatest = isLatestType(type) ? latest(state.latest, record, (r) => decodeLatestRecord(r, city), draft) : state.latest;
      const nextRoles = type === ROLE_TYPE ? addRole(state.roles, record, draft) : state.roles;
      const nextInvites = type === INVITE_TYPE ? addInvite(state.invites, record, draft) : state.invites;
      const nextKeyChanges = type === "pol/keys" ? addKeyChange(state.keyChanges, record, draft) : state.keyChanges;
      const nextReviews = type === Reviews.type ? addReview(state.reviews, record, draft) : state.reviews;
      const nextAppWords = type === APP_DEFAULT || type === APP_TAKEDOWN ? addAppWord(state.appWords, record, draft) : state.appWords;
      if (
        nextLatest === state.latest &&
        nextRoles === state.roles &&
        nextInvites === state.invites &&
        nextKeyChanges === state.keyChanges &&
        nextReviews === state.reviews &&
        nextAppWords === state.appWords
      ) {
        return state;
      }
      return {
        latest: nextLatest,
        roles: nextRoles,
        invites: nextInvites,
        keyChanges: nextKeyChanges,
        reviews: nextReviews,
        appWords: nextAppWords,
      };
    },
    retract(state, path, draft) {
      const { type } = path;
      const nextLatest = isLatestType(type) ? retractPath(state.latest, path, draft) : state.latest;
      const nextRoles = type === ROLE_TYPE ? retractRecordsAtPath(state.roles, path, draft) : state.roles;
      const nextInvites = type === INVITE_TYPE ? retractRecordsAtPath(state.invites, path, draft) : state.invites;
      const nextKeyChanges = type === "pol/keys" ? retractRecordsAtPath(state.keyChanges, path, draft) : state.keyChanges;
      const nextReviews = type === Reviews.type ? retractRecordsAtPath(state.reviews, path, draft) : state.reviews;
      const nextAppWords =
        type === APP_DEFAULT || type === APP_TAKEDOWN ? retractRecordsAtPath(state.appWords, path, draft) : state.appWords;
      if (
        nextLatest === state.latest &&
        nextRoles === state.roles &&
        nextInvites === state.invites &&
        nextKeyChanges === state.keyChanges &&
        nextReviews === state.reviews &&
        nextAppWords === state.appWords
      ) {
        return state;
      }
      return {
        latest: nextLatest,
        roles: nextRoles,
        invites: nextInvites,
        keyChanges: nextKeyChanges,
        reviews: nextReviews,
        appWords: nextAppWords,
      };
    },
    view(state): EmbassySlice {
      const sortedLatest = entriesOf(state.latest)
        .slice()
        .sort((a, b) => (a.at !== b.at ? a.at - b.at : a.rawCid.compare(b.rawCid)));

      const invitations: Invitation[] = [];
      const seatHeld: HeldRecord[] = [];
      const seatSteps: SeatStep[] = [];
      let parsedCard: ParsedCard | undefined;
      const asks: Ask[] = [];
      const titles = new Map<string, string>();
      const listingNames = new Map<string, string>();
      const switches = new Map<string, Switched>();
      const rawGrants: { readonly rawCid: Cid; readonly entry: EmbassySocialGrant }[] = [];
      const entityVersions: SocialEntityVersion[] = [];
      const visitorHeld: HeldRecord[] = [];

      for (const { value } of sortedLatest) {
        switch (value.tag) {
          case "invite":
            invitations.push(value.invitation);
            seatHeld.push(value.record);
            break;
          case "claim":
            seatHeld.push(value.record);
            seatSteps.push({ cid: value.record.cid, header: value.record.header, body: value.record.body });
            break;
          case "card":
            parsedCard = value.card;
            break;
          case "ask":
            asks.push(value.ask);
            break;
          case "event":
            titles.set(value.ref, value.title);
            break;
          case "listing":
            listingNames.set(value.id, value.title);
            break;
          case "switch":
            switches.set(value.key, value.switched);
            break;
          case "grant":
            rawGrants.push(value);
            break;
          case "entity":
            entityVersions.push(value.version);
            break;
          case "visitor":
            visitorHeld.push(value.record);
            break;
        }
      }

      const notes = new Map<string, string>();
      const roleRecords: GovernanceRecord[] = [...state.roles.values()]
        .sort((a, b) => Number(a.header.at) - Number(b.header.at) || a.record.cid.compare(b.record.cid))
        .map((entry) => {
          if (entry.note !== undefined) notes.set(entry.record.cid.toString(), entry.note);
          return entry.record;
        });
      const { chain } = orderChain(roleRecords);
      const town: Town = {
        did: city,
        chain,
        state: cityState(city, chain, invitations, seatSteps),
        invitations,
        seatSteps,
        ...(notes.size > 0 ? { notes } : {}),
      };

      const invites: InviteVersion[] = [...state.invites.values()]
        .map((entry) => entry.version)
        .sort((a, b) => a.at - b.at || compareCid(a.cid, b.cid));
      const keys = new Map(invites.filter((v) => !v.removed).map((v) => [v.cid, v.key]));

      asks.sort((a, b) => a.at - b.at || compareCid(a.id, b.id));
      const card: CardRead = {
        name: parsedCard?.name ?? "",
        tagline: parsedCard?.tagline ?? "",
        about: parsedCard?.about ?? "",
        logo: parsedCard?.logo ?? "",
        admit: parsedCard?.admit ?? "",
        listed: parsedCard?.listed ?? true,
        asked: parsedCard?.asked ?? 0,
        closed: parsedCard?.closed ?? 0,
        asks,
      };

      const keyChanges: KeyChange[] = [...state.keyChanges.values()]
        .map((entry) => entry.change)
        .sort((a, b) => a.at - b.at || compareCid(a.id, b.id));

      const reviewWords: ReviewWord[] = [...state.reviews.values()]
        .map((entry) => ({
          id: entry.id,
          by: entry.by,
          at: entry.at,
          ok: entry.ok,
          title: titles.get(entry.key) ?? "",
        }))
        .sort((a, b) => a.at - b.at || compareCid(a.id, b.id));

      const rawWords: AppWord[] = [...state.appWords.values()]
        .map((entry) => entry.word)
        .sort((a, b) => a.at - b.at || compareCid(a.id, b.id));
      const apps: AppWord[] = rawWords.length > 0 ? rawWords.map((w) => ({ ...w, name: listingNames.get(w.app) ?? "" })) : rawWords;

      const grantWinners = new Map<string, { readonly rawCid: Cid; readonly entry: EmbassySocialGrant }>();
      for (const candidate of rawGrants) {
        const { rawCid, entry } = candidate;
        if (!hasRole(town.state, entry.by, "coordinator")) continue;
        const id = `${entry.platform}\u0000${entry.account}`;
        const prev = grantWinners.get(id);
        if (!prev || entry.at > prev.entry.at || (entry.at === prev.entry.at && rawCid.compare(prev.rawCid) > 0)) {
          grantWinners.set(id, { rawCid, entry });
        }
      }
      const socialGrants = [...grantWinners.values()]
        .map((w) => {
          const resolved = w.entry.members.map((did) => resolveSeatDid(town.state, did));
          const members = resolved.filter((did, i) => resolved.indexOf(did) === i);
          return members.every((did, i) => did === w.entry.members[i]) ? w.entry : { ...w.entry, members };
        })
        .filter((g) => g.shared && (g.members.length > 0 || g.roles.length > 0))
        .sort((a, b) => SOCIAL_PLATFORMS.indexOf(a.platform) - SOCIAL_PLATFORMS.indexOf(b.platform) || a.account.localeCompare(b.account));

      const socialEntities = resolveSocialEntities(entityVersions, (did) => hasRole(town.state, did, "coordinator"));

      const office = (did: string): boolean => hasRole(town.state, did, "coordinator");
      const seatsObj = seatsOf(seatHeld, city, office);
      const seats = seatsObj.list;
      const handles = handlesOf(visitorHeld, city, seatsObj, office);
      const revoked = revokedAtOf(visitorHeld, city, office);
      const visitorMap = new Map<string, { garden: boolean; services: Set<string>; at: number }>();
      const touchVisitor = (did: string, at: number) => {
        const had = visitorMap.get(did);
        if (had) {
          if (at > had.at) had.at = at;
          return had;
        }
        const made = { garden: false, services: new Set<string>(), at };
        visitorMap.set(did, made);
        return made;
      };
      for (const r of visitorHeld) {
        const { type, by, key, body } = r.header;
        if (body === null) continue;
        const at = Number(r.header.at);
        if (type === "garden/name" || (type === "site/card" && key === "card") || (type === "site/index" && key === "site")) {
          if (!assignable(by) || by === city || town.state.residents.has(by)) continue;
          const rev = revoked.get(by);
          if (rev !== undefined && at <= rev) continue;
          const v = touchVisitor(by, at);
          v.services.add("garden");
          v.services.add("storage");
          if (type === "garden/name" || (type === "site/index" && r.body?.off !== true)) v.garden = true;
        } else if (type === QUOTA_GRANT_TYPE || type === TALK_GRANT_TYPE) {
          const target = r.body?.to;
          if (typeof target !== "string" || !assignable(target) || target === city || town.state.residents.has(target)) continue;
          const v = touchVisitor(target, at);
          v.services.add(type === TALK_GRANT_TYPE ? "zutalk" : typeof r.body?.service === "string" ? r.body.service : "quota");
        }
      }
      const visitors: EmbassyVisitor[] = [...visitorMap.entries()]
        .map(
          ([id, v]): EmbassyVisitor => ({
            id,
            handle: handles.get(id) ?? "",
            garden: v.garden,
            services: [...v.services].sort(),
            at: v.at,
          }),
        )
        .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
      return {
        town,
        invites,
        keys,
        card,
        keyChanges,
        elsewhere: { reviews: reviewWords, apps },
        switches,
        socialGrants,
        socialEntities,
        seats,
        visitors,
        handles,
      };
    },
  };
}
