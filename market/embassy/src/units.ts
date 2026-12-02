import {
  compareCid,
  draftMap,
  EMPTY_PATHS,
  Events,
  entriesOf,
  type FoldDraft,
  type HeldRecord,
  latest,
  type Paths,
  parseHeld,
  Reviews,
  retractPath,
  retractRecordsAtPath,
  type Unit,
} from "@pol/app-kit";
import { cardOf } from "@pol/contract/city";
import { grantKey, parseSocialGrant, SOCIAL_GRANT_TYPE, SOCIAL_PLATFORMS } from "@pol/contract/svc/social";
import { SWITCH_TYPE } from "@pol/contract/svc/switch";
import {
  cityState,
  type GovernanceRecord,
  hasRole,
  INVITE_TYPE,
  type Invitation,
  orderChain,
  parseInviteBody,
  parseRoleBody,
  ROLE_TYPE,
} from "@pol/zu";
import { ASK_TYPE, type Ask, CARD_KEY, CARD_TYPE, type CardRead, changeOf, type KeyChange, KIND_OF, text } from "./card.ts";
import type { InviteVersion } from "./city.ts";
import { APP_TYPES, type AppWord, appIdOf, type Elsewhere, type ReviewWord } from "./elsewhere.ts";
import type { EmbassySocialGrant } from "./model.ts";
import { noteOfRole, type Town } from "./town.ts";

interface EmbassyState {
  readonly latest: Paths<HeldRecord>;
  readonly roles: ReadonlyMap<string, HeldRecord>;
  readonly invites: ReadonlyMap<string, HeldRecord>;
  readonly keyChanges: ReadonlyMap<string, HeldRecord>;
  readonly reviews: ReadonlyMap<string, HeldRecord>;
  readonly appWords: ReadonlyMap<string, HeldRecord>;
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

function addAll(map: ReadonlyMap<string, HeldRecord>, record: HeldRecord, draft?: FoldDraft): ReadonlyMap<string, HeldRecord> {
  const key = record.cid.toString();
  const prev = map.get(key);
  if (prev !== undefined && prev.pending === record.pending && prev.body === record.body) return map;
  const next = draftMap(map, draft);
  next.set(key, record);
  return next;
}

function isLatestType(type: string): boolean {
  return (
    type === INVITE_TYPE ||
    type === CARD_TYPE ||
    type === ASK_TYPE ||
    type === Events.type ||
    type === APP_LISTING ||
    type === SWITCH_TYPE ||
    type === SOCIAL_GRANT_TYPE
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
  if (type === APP_DEFAULT || type === APP_TAKEDOWN || type === APP_LISTING) return true;
  if (type === CARD_TYPE && by === city && key === CARD_KEY) return true;
  if (type === "pol/keys" && by === city) return true;
  if (type === SWITCH_TYPE && by === city) return true;
  if (type === SOCIAL_GRANT_TYPE && isCityGrantKey(city, key)) return true;
  return false;
}

/** Pure order-invariant fold unit for embassy's city governance, card, and activity records. */
export function embassyUnit(city: string): Unit<EmbassyState, EmbassySlice> {
  return {
    key: "embassy.records",
    reads: [
      { to: city, type: ROLE_TYPE, all: true },
      { to: city, type: INVITE_TYPE, all: true },
      { by: city, to: city, type: CARD_TYPE, key: CARD_KEY },
      { to: city, type: ASK_TYPE },
      { by: city, to: city, type: "pol/keys", all: true },
      { by: city, to: city, type: SWITCH_TYPE },
      { to: city, type: SOCIAL_GRANT_TYPE },
      { to: city, type: Reviews.type, all: true },
      { to: city, type: Events.type },
      { to: city, type: APP_DEFAULT, all: true },
      { to: city, type: APP_TAKEDOWN, all: true },
      { to: city, type: APP_LISTING },
    ],
    version: 3,
    init: () => EMPTY_STATE,
    apply(state, record, draft) {
      if (!isRelevant(city, record)) return state;
      const { type } = record.header;
      const nextLatest = isLatestType(type) ? latest(state.latest, record, (r) => r, draft) : state.latest;
      const nextRoles = type === ROLE_TYPE ? addAll(state.roles, record, draft) : state.roles;
      const nextInvites = type === INVITE_TYPE ? addAll(state.invites, record, draft) : state.invites;
      const nextKeyChanges = type === "pol/keys" ? addAll(state.keyChanges, record, draft) : state.keyChanges;
      const nextReviews = type === Reviews.type ? addAll(state.reviews, record, draft) : state.reviews;
      const nextAppWords = type === APP_DEFAULT || type === APP_TAKEDOWN ? addAll(state.appWords, record, draft) : state.appWords;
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
      const latestAll = entriesOf(state.latest)
        .slice()
        .sort((a, b) => (a.at !== b.at ? a.at - b.at : a.rawCid.compare(b.rawCid)))
        .map((e) => e.value);

      const notes = new Map<string, string>();
      const roleRecords: GovernanceRecord[] = [...state.roles.values()]
        .sort((a, b) => Number(a.header.at) - Number(b.header.at) || a.cid.compare(b.cid))
        .map((r) => {
          const note = noteOfRole(r.body);
          if (note !== undefined) notes.set(r.cid.toString(), note);
          return { cid: r.cid, header: r.header, body: r.body && parseRoleBody(r.body) };
        });
      const invitations: Invitation[] = [];
      for (const r of latestAll) {
        if (r.header.type !== INVITE_TYPE) continue;
        const hash = r.body && parseInviteBody(r.body);
        if (hash) invitations.push({ cid: r.cid, header: r.header, hash });
      }
      const { chain } = orderChain(roleRecords);
      const town: Town = {
        did: city,
        chain,
        state: cityState(city, chain, invitations),
        invitations,
        ...(notes.size > 0 ? { notes } : {}),
      };

      const invites: InviteVersion[] = [...state.invites.values()]
        .map((r) => ({
          cid: r.cid.toString(),
          by: r.header.by,
          key: r.header.key,
          to: r.header.to,
          at: Number(r.header.at),
          removed: r.header.body === null || (r.body === undefined && r.header.body === undefined),
          pending: r.pending === true,
        }))
        .sort((a, b) => a.at - b.at || compareCid(a.cid, b.cid));
      const keys = new Map(invites.filter((v) => !v.removed).map((v) => [v.cid, v.key]));

      const cardRec = latestAll.find((r) => r.header.type === CARD_TYPE && r.header.by === city && r.header.key === CARD_KEY);
      const cardBody = cardRec?.body as Record<string, unknown> | undefined;
      const asks: Ask[] = [];
      for (const r of latestAll) {
        if (r.header.type !== ASK_TYPE) continue;
        const change = changeOf(r.body as Record<string, unknown> | undefined);
        if (change) asks.push({ id: String(r.cid), by: r.header.by, at: Number(r.header.at), change, pending: r.pending === true });
      }
      asks.sort((a, b) => a.at - b.at || compareCid(a.id, b.id));
      const card: CardRead = {
        name: text(cardBody?.name),
        tagline: text(cardBody?.tagline),
        about: text(cardBody?.about),
        logo: text(cardBody?.logo),
        admit: cardBody?.admit === "open" || cardBody?.admit === "manual" ? cardBody.admit : "",
        listed: cardBody?.listed !== false,
        asked: typeof cardBody?.asked === "number" ? cardBody.asked : 0,
        closed: cardOf(cardBody)?.closed ?? 0,
        asks,
      };

      const keyChanges: KeyChange[] = [];
      for (const r of state.keyChanges.values()) {
        const body = r.body as Record<string, unknown> | undefined;
        if (typeof body?.by !== "string") continue;
        keyChanges.push({
          id: String(r.cid),
          at: Number(r.header.at),
          by: body.by,
          what: KIND_OF[r.header.key] ?? r.header.key,
          on: body.on !== false,
        });
      }
      keyChanges.sort((a, b) => a.at - b.at || compareCid(a.id, b.id));

      const events = parseHeld(latestAll, Events, city);
      const titles = new Map(events.map((e) => [`${e.by}~${e.key}`, e.body.title]));
      const reviewWords: ReviewWord[] = [];
      for (const held of state.reviews.values()) {
        const item = Reviews.parse(held);
        if (item) reviewWords.push({ id: item.cid, by: item.by, at: item.at, ok: item.body.ok, title: titles.get(item.key) ?? "" });
      }
      reviewWords.sort((a, b) => a.at - b.at || compareCid(a.id, b.id));

      const rawWords: AppWord[] = [];
      for (const { cid, header, body } of state.appWords.values()) {
        if (!body || typeof body.app !== "string" || typeof body.ok !== "boolean" || body.app !== header.key) continue;
        const what = header.type === APP_DEFAULT ? "default" : "takedown";
        rawWords.push({ id: String(cid), by: header.by, at: Number(header.at), what, ok: body.ok, app: body.app, name: "" });
      }
      rawWords.sort((a, b) => a.at - b.at || compareCid(a.id, b.id));

      let apps: AppWord[] = rawWords;
      if (rawWords.length > 0) {
        const wanted = new Set(rawWords.map((w) => w.app));
        const names = new Map<string, string>();
        for (const { header, body } of latestAll) {
          if (header.type !== APP_LISTING) continue;
          if (typeof body?.name !== "string" || typeof body.title !== "string" || body.name !== header.key) continue;
          const id = appIdOf(header.by, body.name);
          if (wanted.has(id)) names.set(id, body.title);
        }
        apps = rawWords.map((w) => ({ ...w, name: names.get(w.app) ?? "" }));
      }

      const switches = new Map<string, Switched>();
      for (const r of latestAll) {
        if (r.header.type !== SWITCH_TYPE || r.header.by !== city) continue;
        const body = r.body as Record<string, unknown> | undefined;
        if (typeof body?.on !== "boolean" || typeof body.by !== "string") continue;
        switches.set(r.header.key, { on: body.on, by: body.by, at: Number(r.header.at) });
      }

      const grantWinners = new Map<string, { readonly rawCid: HeldRecord["cid"]; readonly entry: EmbassySocialGrant }>();
      for (const r of latestAll) {
        if (r.header.type !== SOCIAL_GRANT_TYPE) continue;
        if (!r.body || typeof r.body !== "object" || Array.isArray(r.body) || r.body instanceof Uint8Array) continue;
        const parsed = parseSocialGrant(r.body as Readonly<Record<string, unknown>>);
        if (!parsed || parsed.holder !== city || r.header.key !== grantKey(parsed.platform, city, parsed.account)) continue;
        if (!hasRole(town.state, r.header.by, "coordinator")) continue;
        const id = `${parsed.platform}\u0000${parsed.account}`;
        const at = Number(r.header.at);
        const prev = grantWinners.get(id);
        if (!prev || at > prev.entry.at || (at === prev.entry.at && r.cid.compare(prev.rawCid) > 0)) {
          grantWinners.set(id, {
            rawCid: r.cid,
            entry: {
              key: r.header.key,
              cid: r.cid.toString(),
              by: r.header.by,
              at,
              pending: r.pending === true,
              platform: parsed.platform,
              account: parsed.account,
              ...(parsed.handle !== undefined ? { handle: parsed.handle } : {}),
              ...(parsed.name !== undefined ? { name: parsed.name } : {}),
              shared: parsed.shared,
              members: parsed.members,
              roles: parsed.roles,
            },
          });
        }
      }
      const socialGrants = [...grantWinners.values()]
        .map((w) => w.entry)
        .filter((g) => g.shared && (g.members.length > 0 || g.roles.length > 0))
        .sort((a, b) => SOCIAL_PLATFORMS.indexOf(a.platform) - SOCIAL_PLATFORMS.indexOf(b.platform) || a.account.localeCompare(b.account));

      return { town, invites, keys, card, keyChanges, elsewhere: { reviews: reviewWords, apps }, switches, socialGrants };
    },
  };
}
