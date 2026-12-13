import { type CityView, resolveCityDid } from "@pol/contract/city";
import { compareCid, latest, type Paths, type Unit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { recordCodeMap, recordSlug } from "@pol/contract/routes";
import { formatZuUri, isAcceptedDid, isKey, isType, sha256, toHex, utf8 } from "@pol/zu";
import { Hidden, Marks } from "./archive.ts";
import { type Creator, type CreatorCredits, isCreditUrl } from "./creator.ts";
import { calendarFromHeld, type Happening, heldInCidOrder, ref, SourceAccounts } from "./events.ts";
import { type ArchiveMaterialItem, archiveMaterialsUnit } from "./materials.ts";
import { type PostNoteItem, PostNotes, postNoteArchiveKey, postNoteTitle } from "./post.ts";
import { parseHeld, v02FromHeld } from "./v02.ts";

export interface CreatorEntry extends CreatorCredits {
  readonly id: string;
  readonly kind: "event" | "work" | "post" | "article";
  readonly role: "performer" | "creator" | "related";
  readonly name: string;
  readonly at: number;
  readonly href: string;
  readonly url?: string;
  readonly lang?: string;
  readonly event?: string;
  readonly isBasedOn?: readonly string[];
  readonly performer?: readonly Creator[];
  readonly organizer?: readonly Creator[];
}

export interface CreatorCatalogue {
  readonly people: readonly string[];
  readonly profile: (did: string) => readonly CreatorEntry[];
}

interface Folded {
  readonly resolve: (city: CityView) => CreatorCatalogue;
}

interface Work extends CreatorCredits {
  readonly id: string;
  readonly kind: "work" | "article" | "post";
  readonly name: string;
  readonly at: number;
  readonly block: string;
  readonly event?: string;
  readonly from?: readonly string[];
  readonly url?: string;
  readonly lang?: string;
}

export function workPath(by: string, type: string, key: string): string | undefined {
  if (!isAcceptedDid(by) || !isType(type) || !isKey(key)) return undefined;
  return formatZuUri({ authority: by, type, key });
}

export function eventCredits(
  agenda: readonly { readonly who: string; readonly by?: string; readonly at: number }[],
  hosts: readonly string[],
) {
  const seen = new Set<string>();
  const performer: Creator[] = [];
  for (const part of [...agenda].sort((a, b) => a.at - b.at)) {
    const name = part.who.trim();
    const did = part.by?.startsWith("did:") ? part.by : undefined;
    if ((!did && !name) || (did && seen.has(did))) continue;
    if (did) seen.add(did);
    performer.push({ ...(did ? { did } : {}), ...(name ? { name } : {}) });
  }
  const organizer = [...new Set(hosts)].filter((h) => h.trim()).map((h) => (h.startsWith("did:") ? { did: h } : { name: h }));
  return { ...(performer.length ? { performer } : {}), ...(organizer.length ? { organizer } : {}) };
}

function credits(value: CreatorCredits): CreatorCredits {
  return { ...(value.creator ? { creator: value.creator } : {}), ...(value.creditText ? { creditText: value.creditText } : {}) };
}

export function publicArchiveGate(held: readonly HeldRecord[], city: CityView, happenings: readonly Happening[]) {
  const events = new Map(happenings.filter((e) => e.standing === "on" && !e.binned).map((e) => [e.ref, e]));
  const residents = new Set(city.residents);
  const coordinators = new Set(city.holders.coordinator);
  const reviewers = new Set([...coordinators, ...city.holders.curator]);
  const byRef = new Map<string, { by: string; at: number; cid: string; to: string; hide: boolean }[]>();
  const marks = [
    ...parseHeld(held, Marks, city.did).map((m) => ({ ...m, to: m.body.to, hide: false })),
    ...parseHeld(held, Hidden, city.did).map((m) => ({ ...m, to: "hide", hide: true })),
  ].sort((a, b) => a.at - b.at || compareCid(a.cid, b.cid));
  for (const m of marks) {
    const list = byRef.get(m.key);
    if (list) list.push(m);
    else byRef.set(m.key, [m]);
  }
  return (by: string, refs: readonly string[], event?: string): boolean => {
    const ev = event && events.get(event);
    const hosts = ev ? (ev.hosts ?? [ev.host]) : [];
    let approved = by === city.did || residents.has(by) || coordinators.has(by) || hosts.includes(by);
    let open = true;
    let personal = false;
    const changes = [...new Set(refs)].flatMap((r) => byRef.get(r) ?? []).sort((a, b) => a.at - b.at || compareCid(a.cid, b.cid));
    for (const m of changes) {
      if (by === m.by && (m.to === "mine" || m.to === "open")) personal = m.to === "mine";
      if (m.to === "mine") continue;
      const mayReview = coordinators.has(m.by) || (m.to !== "drop" && hosts.includes(m.by)) || (m.hide && reviewers.has(m.by));
      if (m.by !== by && !mayReview) continue;
      if (mayReview) approved = true;
      open = m.to === "open";
    }
    return open && approved && !personal;
  };
}

function catalogue(
  city: CityView,
  held: readonly HeldRecord[],
  events: readonly Happening[],
  materials: readonly ArchiveMaterialItem[],
  posts: readonly PostNoteItem[],
  here: (ref: string) => string,
): CreatorCatalogue {
  const visible = new Map(
    events
      .filter((e) => e.standing === "on" && !e.binned && e.body.scope !== "link" && (e.body.scope !== "polis" || city.resident))
      .map((e) => [e.ref, e]),
  );
  const accepts = publicArchiveGate(held, city, events);
  const publishers = new Set([city.did, ...city.residents, ...city.holders.coordinator]);
  const eventIds = new Map<string, string>();
  const direct = new Map<string, Set<string>>();
  const people = new Set<string>();
  const entries = new Map<string, CreatorEntry>();
  const credit = (id: string, creators: readonly Creator[] | undefined) => {
    const dids = new Set<string>();
    for (const { did } of creators ?? []) {
      if (!did) continue;
      const subject = resolveCityDid(city, did);
      people.add(did);
      people.add(subject);
      dids.add(subject);
    }
    if (dids.size) direct.set(id, dids);
  };
  const eventCodes = recordCodeMap(visible.keys());
  for (const ev of visible.values()) {
    const id = workPath(ev.host, "ev/event", ev.key);
    if (!id) continue;
    const { title: name, start: at } = ev.body;
    const facts = eventCredits(ev.body.agenda ?? [], ev.hosts ?? [ev.host]);
    eventIds.set(ev.ref, id);
    entries.set(id, { id, kind: "event", role: "performer", name, at, ...facts, href: `/events/${recordSlug(ev.ref, name, eventCodes)}` });
    credit(id, facts.performer);
  }

  const workIds = new Map<string, string>();
  const works: Work[] = [];
  const blockIds = new Map<string, string>();
  const add = (work: Work, aliases: readonly string[]) => {
    for (const alias of aliases) {
      const prior = workIds.get(alias);
      workIds.set(alias, prior === undefined || prior === work.id ? work.id : "");
    }
    if (!blockIds.has(work.block)) blockIds.set(work.block, toHex(sha256(utf8(work.block))));
    workIds.set(work.id, work.id);
    credit(work.id, work.creator);
    works.push(work);
  };
  for (const m of materials) {
    if (m.source !== "archive" || !m.origin) continue;
    const { by, type, key, blockRef: block } = m.origin;
    const id = workPath(by, type, key);
    const aliases = [block, m.ref, ref(by, key)];
    if (!id || !accepts(by, aliases, m.sourceEvent)) continue;
    const event = eventIds.get(m.sourceEvent ?? "");
    add(
      { id, block, kind: "work", name: m.title, at: m.at, ...credits(m), ...(event ? { event } : {}), ...(m.from ? { from: m.from } : {}) },
      aliases,
    );
    for (const a of m.deck?.articles ?? []) {
      if (!a.by || !a.key) continue;
      const article = workPath(a.by, "arc/article", a.key);
      if (!article) continue;
      add({ id: article, block, kind: "article", name: m.title, at: a.at ?? m.at, lang: a.lang, from: [id], ...credits(a) }, [
        ref(a.by, a.key),
      ]);
    }
  }
  for (const note of posts) {
    const id = workPath(note.by, PostNotes.type, note.key);
    const url = note.body.receipts?.find((r) => isCreditUrl(r.url))?.url;
    if (!id || !url || !publishers.has(note.by)) continue;
    const block = ref(note.by, postNoteArchiveKey(note.key));
    const aliases = [block, ref(note.by, note.key)];
    const origin = note.body.event && here(note.body.event);
    if (blockIds.has(block) || !accepts(note.by, aliases, origin)) continue;
    const event = eventIds.get(origin ?? "");
    add(
      {
        id,
        block,
        kind: "post",
        name: postNoteTitle(note.body) || url,
        at: note.at,
        url,
        ...credits(note.body),
        ...(event ? { event } : {}),
        ...(note.body.from ? { from: note.body.from } : {}),
      },
      aliases,
    );
  }

  const blockCodes = recordCodeMap(blockIds.values());
  for (const { block, from, ...work } of works) {
    const blockId = blockIds.get(block);
    if (!blockId) continue;
    const article = work.kind === "article" ? `?article=${encodeURIComponent(work.lang || "orig")}` : "";
    const href = `/archive/b/${recordSlug(blockId, work.name, blockCodes)}${article}`;
    const sources = new Set<string>();
    for (const raw of from ?? []) {
      const id = workIds.get(here(raw));
      if (id && id !== work.id) sources.add(id);
    }
    entries.set(work.id, { ...work, role: "creator", href, ...(sources.size ? { isBasedOn: [...sources] } : {}) });
  }
  const ordered = [...entries.values()].sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
  return {
    people: [...people].sort(),
    profile(did) {
      const subject = resolveCityDid(city, did);
      const matches = (id: string) => direct.get(id)?.has(subject) === true;
      const results: CreatorEntry[] = [];
      for (const item of ordered) {
        if (matches(item.id)) results.push(item);
        else if (item.kind === "post" && ((item.event && matches(item.event)) || item.isBasedOn?.some(matches))) {
          results.push({ ...item, role: "related" });
        }
      }
      return results;
    },
  };
}

export function creatorCatalogueUnit(city: string, key: string): Unit<Paths<HeldRecord>, Folded> {
  const materials = archiveMaterialsUnit(city, key);
  return {
    ...materials,
    version: 1,
    reads: [...materials.reads, { to: city, type: PostNotes.type }, { to: city, type: SourceAccounts.type }],
    apply(state, record, draft) {
      if (record.header.to === city && (record.header.type === PostNotes.type || record.header.type === SourceAccounts.type)) {
        return latest(state, record, (r) => r, draft);
      }
      return materials.apply(state, record, draft);
    },
    view(state) {
      const held = heldInCidOrder(state);
      const v02 = v02FromHeld(held, city);
      const posts = parseHeld(held, PostNotes, city);
      const sources = materials.view(state);
      return {
        resolve(view) {
          if (view.did !== city) return { people: [], profile: () => [] };
          const happenings = calendarFromHeld(held, view, v02);
          const { archiveMaterials } = sources.resolve(view, { ready: true, happenings });
          return catalogue(view, held, happenings, archiveMaterials, posts, v02.here);
        },
      };
    },
  };
}
