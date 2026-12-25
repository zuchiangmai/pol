import { archiveArticlesFromHeld, articleWorkKind, DeckMaterials, Takes, v02FromHeld } from "@pol/app-kit/kinds";
import { type CityView, citySeatMaps, resolveCityRef } from "@pol/contract/city";
import type { HeldRecord } from "@pol/contract/records";
import { type BoardEditorial, CITY_RECAP_AGENT, type EditorialReplay } from "@pol/contract/svc/workflow";
import type { Storage } from "@pol/host";
import { Cid, decode, decodeHeader, isValueMap, type Role } from "@pol/zu";
import type { Context } from "cordis";

const LOOKBACK_MS = 7 * 86_400_000;
const PAGE = 256;
const READ_TYPES = ["ev/event", Takes.type, DeckMaterials.type, "arc/article", "arc/hide", "arc/mark", "v02/link"];

export interface CityAssigningEditor {
  manage(city: string, revision: (agentId?: string) => number): () => void;
  progress(city: string, me: string, now: number, read: (since: number) => EditorialReplay[]): BoardEditorial[];
}

export function cityView({ cities }: Context, city: string): CityView {
  const state = cities.state(city);
  const holding = (role: Role) => [...state.roles].flatMap(([did, roles]) => (roles.has(role) ? [did] : []));
  return {
    did: city,
    label: "",
    me: undefined,
    residents: [...state.residents],
    holders: { coordinator: holding("coordinator"), curator: holding("curator"), inviter: holding("inviter") },
    roles: [],
    resident: false,
    terms: cities.terms(city),
    loaded: true,
    ...citySeatMaps(state),
  };
}

function currentRecords(storage: Storage, city: string, type: string): HeldRecord[] {
  const held: HeldRecord[] = [];
  for (let from: { at: bigint; cid: Uint8Array } | undefined; ; ) {
    const page = storage.catalog.recentCurrent({ to: city, type }, PAGE, from);
    for (const row of page) {
      const header = decodeHeader(row.header);
      const body = row.body ? decode(row.body) : undefined;
      if (typeof header !== "string" && isValueMap(body)) held.push({ cid: Cid.fromBytes(row.cid), header, body });
    }
    from = page.at(-1);
    if (!from || page.length < PAGE) return held;
  }
}

export function eventsWithRecap(held: readonly HeldRecord[], view: CityView): Set<string> {
  const old = v02FromHeld(held, view.did);
  const here = (ref: string) => resolveCityRef(view, old.here(ref));
  const eventOf = new Map<string, string>();
  for (const type of [Takes.type, DeckMaterials.type]) {
    for (const { header, body } of held) {
      if (header.type !== type) continue;
      const take = typeof body?.take === "string" ? eventOf.get(here(body.take)) : undefined;
      const event = typeof body?.event === "string" ? here(body.event) : take;
      if (event) eventOf.set(here(`${header.by}~${header.key}`), event);
    }
  }
  const residents = new Set(view.residents);
  const events = new Set<string>();
  for (const { by, body, archived, pending } of archiveArticlesFromHeld(held, view, old)) {
    if (archived || pending || body.private || articleWorkKind(body) !== "recap") continue;
    const sources = [body.deck, ...(body.from ?? [])].map((ref) => ref && eventOf.get(here(ref)));
    for (const event of [body.event && here(body.event), ...sources]) {
      if (event && (by === view.did || residents.has(by) || event.startsWith(`${by}~`))) events.add(event);
    }
  }
  return events;
}

export function assigningEditor(storage: Storage, view: () => CityView): CityAssigningEditor {
  const running = () => 1;
  let revisionOf: (agentId?: string) => number = running;
  let seen: { readonly version: string; readonly events: Set<string> } | undefined;
  const recaps = (city: string): Set<string> => {
    const version = [...READ_TYPES, "city/role"].map((type) => storage.catalog.version(city, type)).join();
    if (seen?.version !== version) {
      const held = READ_TYPES.flatMap((type) => currentRecords(storage, city, type));
      seen = { version, events: eventsWithRecap(held, view()) };
    }
    return seen.events;
  };
  return {
    manage(_city, revision) {
      revisionOf = revision;
      return () => {
        if (revisionOf === revision) revisionOf = running;
      };
    },
    progress(city, _me, now, read) {
      const rows = read(now - LOOKBACK_MS);
      if (rows.length === 0) return [];
      const revision = revisionOf(CITY_RECAP_AGENT);
      const waiting = revision < 0 ? "revoked" : revision === 0 ? "paused" : "waiting";
      const written = recaps(city);
      return rows
        .map((row) => ({ ...row, owner: "", canOpen: false, assignment: written.has(row.event) ? "published" : waiting }))
        .sort((a, b) => b.updatedAt - a.updatedAt || a.event.localeCompare(b.event));
    },
  };
}
