// 花园's model (model.ts): the person's draft, kept with ctx.data on this
// device only until they publish; what they and others published, read from
// the records on this device and folded into a snapshot, so the page never
// waits; and the actions. The compartment has no clock, no timer and no
// network: time is ctx.clock's, randomness ctx.random's, a name and a quota
// are the city's host's (ctx.garden), every byte of a file goes through
// files.ts (ctx.files), and a link's card is the city's link service
// (svc.link), which a city may not run. `open` is what a visitor's page at
// /@name draws from: a site opened by its owner's name, read from the records
// on this device.
//
// The opening's first reading asks the city's host (ctx.city.refresh, the
// person's space with ctx.garden.mine); a reading again after records changed
// reads this device alone (ctx.city.settled), and asks for the person's space
// again only when a name of theirs came or went, or they took one.
//
// Publishing signs the draft: each page reachable from the home page as a
// site/page (its blocks, and a plain text for readers that know no blocks),
// then a site/index naming them, then the card when it changed. With no way
// to the city these are kept here and delivered later, marked pending
// meanwhile (pol's duty, not the app's: nothing here refuses for want of a
// network).
//
// Nothing here refuses for want of an identity either: a write goes to the
// store, which asks the person for one first (store/no-identity) and refuses
// until they have it. Only a resident publishes or takes a name (hosted).

import {
  type AppContext,
  cell,
  type Item,
  notYet as kitNotYet,
  Names,
  type PAGE_SERVICES,
  readV02,
  refusal,
  SITE_NAME,
  type Space,
  sliceUnit,
} from "@pol/app-kit";
import { type BlobRef, isValueMap, type ValueMap } from "@pol/zu";
import { dataUrlBytes } from "./bytes.ts";
import { bare, blocksText, draftFrom, isMedia, LIMIT, plain, prune, type Snapshot, snapshot, template, untouched, WORDS } from "./draft.ts";
import { type Files, NO_UPLOAD } from "./files.ts";
import type {
  Block,
  Draft,
  FileRef,
  Garden,
  GardenModel,
  GardenView,
  GuideMode,
  Named,
  Opened,
  Page,
  Published,
  PublishResult,
  Shown,
  SiteStyle,
  TemplateWords,
  Tree,
  Unpublished,
  Version,
  Where,
} from "./model.ts";
import { type CardRecord, Cards, fileRef, Indexes, type IndexRecord, type PageRecord, Pages } from "./records.ts";

export type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "garden" | "data" | "random" | "files", "svc.link">;

const DRAFT = "garden/draft";
const LOCAL = "garden/local";
/** The largest site, without its pictures, that one publish takes (V0.2: a record had to go in one batch). */
const TEXT_MAX = 840_000;
const MB = 1_048_576;
const UNDO_MAX = 200;
const GUIDE_KEYS = { editor: "guide-seen", upload: "guide-seen-upload" } as const;

/** Why a picture cannot be taken from a link: the city's link service names a page's picture, and nothing fetches it for the person. */
export const NO_LINK_PICTURES = "pictures are not fetched from links yet: the city's link service gives a picture's address, not its bytes";
export const NO_PLOTS = "other sites under a name are not served yet: the city's host serves only the garden at /@name";
/** Why publishing is refused to a person with no name in the city: the name is the site's address (/@name). */
export const NO_NAME = "请先设置名字";

const ALPHA = "abcdefghijklmnopqrstuvwxyz0123456789";
const enc = new TextEncoder();
const bytesOf = (x: unknown): number => enc.encode(JSON.stringify(x)).length;
/** A value as a record or ctx.data keeps it: no undefined anywhere. */
const plainValue = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const NO_PROOFS: Garden["proofs"] = { stamps: [], cities: [], channels: [], programs: [] };

interface Person {
  readonly card: Item<CardRecord> | undefined;
  /** Every version of the site/index, oldest first. */
  readonly indexes: Item<IndexRecord>[];
  /** Every version of every page, by key. */
  readonly pages: Map<string, Item<PageRecord>[]>;
}

interface Read {
  readonly city: { readonly did: string; readonly label: string; readonly resident: boolean; readonly residents: readonly string[] };
  readonly people: Map<string, Person>;
  readonly space: Space | undefined;
  /** The newest name the person took, as this device holds their garden/name records: their name while the host cannot be asked. */
  readonly named: string;
  /** The person's own files kept on this device and not yet on the city's host. */
  readonly waiting: ReadonlySet<string>;
}

/** What the snapshot takes from one reading, made once per reading. */
interface FromRead {
  readonly read: Read | undefined;
  readonly shown: Shown;
  readonly pub: Published | null;
  readonly mine: Published | Unpublished | null;
  readonly versions: readonly Version[];
  readonly uploads: readonly Tree[];
  readonly lastUpload: Tree | null;
  readonly sent: ReadonlySet<string>;
  readonly proofs: Garden["proofs"];
  readonly people: ReadonlyMap<string, GardenView>;
}

/** Whether two values read the same: plain data, maps and sets, compared by what they hold. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map && b instanceof Map) || a.size !== b.size) return false;
    for (const [k, v] of a) if (!b.has(k) || !same(v, b.get(k))) return false;
    return true;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set && b instanceof Set) || a.size !== b.size) return false;
    for (const v of a) if (!b.has(v)) return false;
    return true;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}
/** The value as it was when it reads the same: a part of the snapshot that did not change keeps its reference. */
const keptAs = <T>(was: T | undefined, next: T): T => (was !== undefined && same(was, next) ? was : next);
/** Each person's garden as it was when it reads the same, and the map as it was when none changed. */
function keptPeople(was: ReadonlyMap<string, GardenView> | undefined, next: Map<string, GardenView>): ReadonlyMap<string, GardenView> {
  if (!was) return next;
  let changed = was.size !== next.size;
  for (const [did, view] of next) {
    const before = was.get(did);
    if (before !== undefined && same(before, view)) next.set(did, before);
    else changed = true;
  }
  return changed ? next : was;
}

/** The snapshot, keeping the previous one when nothing in it changed. */
const keptGarden = (was: Garden, next: Garden): Garden =>
  (Object.keys(next) as (keyof Garden)[]).every((k) => Object.is(next[k], was[k])) ? was : next;

export function gardenOf(ctx: Ctx, files: Files): GardenModel {
  const newId = (n = 8): string => [...ctx.random.bytes(n)].map((b) => ALPHA[b % 36]).join("");
  const me = (): string => ctx.city.now().me ?? "";

  // ---- what is read ----

  let read: Read | undefined;
  /** The reading under way; a change heard meanwhile (`again`) is read once more before it ends. */
  let reading: Promise<void> | undefined;
  let again = false;
  /** Whether the next reading asks the city's host: the opening's first, and one after the person took a name. */
  let fresh = true;
  /** Files kept this time, by the name pages refer to them by. */
  const known = new Map<string, FileRef>();
  /** Every file's blob reference and media type, by CID: kept this time, or read from what was published. */
  const blobs = new Map<string, BlobRef>();
  let types: ReadonlyMap<string, string> = new Map();
  const typed = (cid: string, type: string): void => {
    if (types.get(cid) !== type) types = new Map(types).set(cid, type);
  };

  const personOf = (did: string): Person => read?.people.get(did) ?? { card: undefined, indexes: [], pages: new Map() };
  const headOf = (p: Person): Item<IndexRecord> | undefined => p.indexes.at(-1);
  const cardName = (p: Person): string => p.card?.body.name ?? "";

  /** The pages of one version, each as it was published with it. */
  const pagesOf = (p: Person, index: Item<IndexRecord>): Record<string, Page> => {
    const out: Record<string, Page> = {};
    const ids = index.body.pages ?? [];
    ids.forEach((id, i) => {
      const versions = p.pages.get(id) ?? [];
      const cid = index.body.cids?.[i];
      const found = versions.find((v) => v.cid === cid) ?? versions.filter((v) => v.at <= index.at).at(-1);
      if (!found) return;
      const body = found.body;
      out[id] = {
        title: body.pageTitle ?? (body.home ? "" : body.title),
        blocks:
          body.blocks ?? body.text.split(/\n{2,}/).map((text) => ({ id: newId(6), type: "paragraph", content: text ? [{ text }] : [] })),
      };
    });
    return out;
  };

  const listedOf = (index: Item<IndexRecord>): Record<string, FileRef> => {
    const out: Record<string, FileRef> = {};
    for (const [path, ref] of Object.entries(index.body.files ?? {})) {
      const f = fileRef(ref);
      if (f) out[path] = f;
    }
    return out;
  };

  /** What the proof blocks show. Of V0.2's four, pol knows the city the person lives in; the rest wait for their apps' records. */
  const proofsOf = (owner: string): Garden["proofs"] => {
    const city = read?.city;
    const cities = city?.residents.includes(owner) ? [{ id: city.did, name: city.label }] : [];
    return { stamps: [], cities, channels: [], programs: [] };
  };

  const versionOf = (p: Person, owner: string, index: Item<IndexRecord>): Published | Unpublished | null => {
    if (index.body.off) return { id: index.cid, at: index.at, by: owner, off: true, pending: index.pending };
    if (index.body.kind === "static" || index.body.root === undefined) return null;
    const pages = pagesOf(p, index);
    if (!Object.hasOwn(pages, index.body.root)) return null;
    const filesListed = listedOf(index);
    // A version is unsent while its record, or a file it lists, has not reached the city's host.
    const unsent = index.pending || (owner === me() && Object.values(filesListed).some((f) => read?.waiting.has(f.hash)));
    return {
      id: index.cid,
      at: index.at,
      by: owner,
      plot: "",
      prev: "",
      root: index.body.root,
      pages,
      style: (index.body.style ?? {}) as SiteStyle,
      cites: [],
      files: filesListed,
      name: cardName(p),
      proofs: proofsOf(owner),
      versions: p.indexes.length,
      forks: 1,
      pending: unsent,
    };
  };

  const treeOf = (index: Item<IndexRecord>): Tree => ({
    id: index.cid,
    at: index.at,
    body: { kind: index.body.kind ?? "garden", ...(index.body.off ? { off: true } : {}), files: listedOf(index) },
  });
  /** The last version shown, not counting a take-down; of one form when `kind` is given. */
  const lastOf = (p: Person, kind = ""): Item<IndexRecord> | undefined =>
    p.indexes.filter((i) => !i.body.off && (kind === "" || (i.body.kind ?? "garden") === kind)).at(-1);

  const readOnce = async (): Promise<void> => {
    const asking = fresh;
    fresh = false;
    const view = asking ? await ctx.city.refresh() : await ctx.city.settled();
    const [ownCards, ownIndexes, ownPages, names, v02] = await Promise.all([
      Cards.list(ctx.store, { to: view.did, key: "card" }),
      Indexes.list(ctx.store, { to: view.did, key: "site", all: true }),
      Pages.list(ctx.store, { to: view.did, all: true }),
      view.me === undefined ? Promise.resolve([]) : Names.list(ctx.store, { to: view.did, by: view.me }),
      readV02(ctx.store, view.did, ["site/*"]),
    ]);
    // Taking a name lets the one before go (packages/garden host.ts): the newest is the person's name.
    const named = [...names].sort((a, b) => b.at - a.at)[0]?.key ?? "";
    // The person's space on the city's host: asked at the opening, and again when a name of theirs came or went. The host
    // may run without garden: the site is still written, only the name and the quota are missing.
    const space = asking || named !== (read?.named ?? "") ? await ctx.garden.mine().catch(() => undefined) : (read?.space ?? undefined);
    // What the city keeps from V0.2 in its authors' place (packages/upgrade): a site and a card each author had, read
    // as theirs until they sign it again, under the DID that continues them (or their stand-in, until they upgrade).
    const cards = v02.with(Cards, ownCards).filter((c) => c.key === "card");
    const indexes = v02.with(Indexes, ownIndexes).filter((i) => i.key === "site");
    const pages = v02.with(Pages, ownPages);
    type Building = { card: Item<CardRecord> | undefined; indexes: Item<IndexRecord>[]; pages: Map<string, Item<PageRecord>[]> };
    const people = new Map<string, Building>();
    const of = (signer: string): Building => {
      const did = v02.links.did(signer);
      const had = people.get(did);
      if (had) return had;
      const made: Building = { card: undefined, indexes: [], pages: new Map() };
      people.set(did, made);
      return made;
    };
    // A card or a page is read only under the DID that signed it: there is no office here.
    for (const c of cards) if (of(c.by).card === undefined) of(c.by).card = c;
    const oldest = <T extends Item<unknown>>(a: T, b: T): number => a.at - b.at;
    for (const i of [...indexes].sort(oldest)) of(i.by).indexes.push(i);
    for (const p of [...pages].sort(oldest)) {
      const person = of(p.by);
      person.pages.set(p.key, [...(person.pages.get(p.key) ?? []), p]);
    }
    // What every listed file and avatar is, and how the person's own stand on this device.
    const mine = new Set<string>();
    const note = (ref: unknown, owner: string): void => {
      if (ref === null || typeof ref !== "object") return;
      const f = ref as { hash?: unknown; mime?: unknown; blob?: unknown };
      if (typeof f.hash !== "string") return;
      if (typeof f.mime === "string") typed(f.hash, f.mime);
      if (f.blob !== undefined && typeof f.blob === "object") blobs.set(f.hash, f.blob as BlobRef);
      if (owner === view.me) mine.add(f.hash);
    };
    for (const [did, person] of people) {
      for (const i of person.indexes) for (const ref of Object.values(i.body.files ?? {})) note(ref, did);
      const avatar = person.card?.body.avatar;
      if (avatar && "file" in avatar) note(avatar.file, did);
    }
    const states = await Promise.all([...mine].map(async (cid) => [cid, await files.state(cid).catch(() => "absent")] as const));
    read = {
      city: { did: view.did, label: view.label, resident: view.resident, residents: view.residents },
      people,
      space,
      named,
      waiting: new Set(states.filter(([, state]) => state === "pending").map(([cid]) => cid)),
    };
    settleDraft();
  };
  /** Reads again, one reading at a time; whoever waits for it waits for every change heard meanwhile too. */
  const load = (): Promise<void> => {
    if (reading) {
      again = true;
      return reading;
    }
    reading = (async () => {
      try {
        do {
          again = false;
          await readOnce();
          say();
        } while (again);
      } finally {
        reading = undefined;
      }
    })();
    return reading;
  };
  const reload = (): void => void load().catch(() => undefined);

  // ---- the draft: on this device only ----

  /** The words a new site starts with: the source words until the page gives them in the person's language. */
  let words: TemplateWords = WORDS;
  let draft: Draft = template({ name: "", bio: "" }, newId, null, words);
  /** Whether the draft came from this device's keeping (or the person has changed it since this page opened). */
  let kept = false;
  let opened = false;
  let publishing = false;
  let past: { d: Draft; where: Where }[] = [];
  let future: { d: Draft; where: Where }[] = [];
  let lastKey = "";
  let lastAt = 0;
  let here: () => Where = () => null;

  let writing: Promise<void> = Promise.resolve();
  const persist = (): Promise<void> => {
    const value = plainValue(draft);
    if (!isValueMap(value)) return writing;
    writing = writing.then(() => ctx.data.write(DRAFT, "draft", value)).catch(() => undefined);
    return writing;
  };

  const publishedDraft = (pub: Published, owner: Person): Draft => ({
    v: 2,
    root: pub.root,
    pages: plainValue(pub.pages),
    style: plainValue(pub.style),
    rev: draft.rev + 1,
    pubRev: draft.rev + 1,
    based: pub.id,
    profile: { name: owner.card?.body.name ?? "", bio: owner.card?.body.bio ?? "" },
    card: owner.card?.body.avatar ? { avatar: owner.card.body.avatar } : {},
    meta: { base: { tree: pub.id, ...(owner.card ? { card: owner.card.cid } : {}) } },
  });

  /** After a reading: a new device takes up what was published; an untouched draft follows the card; another device's publish is taken up when nothing changed here. */
  const settleDraft = (): void => {
    if (!opened || publishing) return;
    const mine = personOf(me());
    const pub = gardenPub();
    if (!kept && pub) {
      draft = publishedDraft(pub, mine);
      kept = true;
      return;
    }
    if (!kept && untouched(draft)) {
      const profile = { name: mine.card?.body.name ?? "", bio: mine.card?.body.bio ?? "" };
      if (profile.name !== draft.profile.name || profile.bio !== draft.profile.bio) draft = template(profile, newId, null, words);
      return;
    }
    // Another device published, and this draft has not changed since it was last published here: go on from that one.
    if (pub && draft.rev === (draft.pubRev ?? 0) && pub.id !== draft.based) {
      past = [];
      future = [];
      draft = publishedDraft(pub, mine);
      void persist();
    }
  };

  const change = (fn: (d: Draft) => Draft, key = ""): void => {
    const next = fn(draft);
    if (next === draft) return;
    const now = ctx.clock.now();
    if (!key || key !== lastKey || now - lastAt > 1000) keep(past);
    lastKey = key;
    lastAt = now;
    future = [];
    draft = prune({ ...next, rev: draft.rev + 1 });
    kept = true;
    void persist();
    say();
  };
  const keep = (list: { d: Draft; where: Where }[]): void => {
    list.push({ d: draft, where: here() });
    if (list.length > UNDO_MAX) list.shift();
  };
  const restore = (from: typeof past, to: typeof past, onWhere?: (where: Where) => void): boolean => {
    const was = from.pop();
    if (!was) return false;
    keep(to);
    draft = { ...was.d, rev: draft.rev + 1, pubRev: draft.pubRev, based: draft.based };
    lastKey = "";
    onWhere?.(was.where);
    void persist();
    say();
    return true;
  };
  /** Puts another draft in, going on from the version now published: undo brings the one before back. */
  const swapIn = (next: Draft): void => {
    keep(past);
    future = [];
    lastKey = "";
    draft = prune({ ...next, rev: draft.rev + 1, pubRev: draft.pubRev, based: draft.based });
    kept = true;
    void persist();
    say();
  };

  // ---- this device's settings and the guided tour ----

  let pref: Readonly<Record<string, unknown>> = { open: {} };
  const unguided = new Set<GuideMode>(["editor", "upload"]);
  const guide = cell("editor upload");
  const guided = (): void => guide.set((["editor", "upload"] as const).filter((mode) => unguided.has(mode)).join(" "));

  // ---- the snapshot ----

  /** Bookmark blocks whose card is being fetched. */
  let looking: ReadonlySet<string> = new Set();
  let derived: FromRead | undefined;

  function gardenPub(): Published | null {
    const p = personOf(me());
    const last = lastOf(p, "garden");
    const site = last ? versionOf(p, me(), last) : null;
    return site && !site.off ? site : null;
  }
  const mySite = (version = ""): Published | Unpublished | null => {
    const p = personOf(me());
    const index = version ? p.indexes.find((i) => i.cid === version) : headOf(p);
    return index ? versionOf(p, me(), index) : null;
  };
  const shownNow = (): Shown => {
    const p = personOf(me());
    const head = headOf(p);
    if (!head) return { kind: "", off: false, hidden: null };
    if (head.body.off) {
      const last = lastOf(p);
      return { kind: "", off: true, hidden: last ? treeOf(last) : null };
    }
    return { kind: head.body.kind ?? "garden", off: false, hidden: null };
  };
  const viewOf = (owner: string, shown: Shown): GardenView => {
    const p = personOf(owner);
    const head = headOf(p);
    const card = p.card ? { id: p.card.cid, body: p.card.body } : null;
    const profile = p.card ? { name: p.card.body.name, bio: p.card.body.bio } : {};
    const plots = new Map<string, "garden" | "static">(head && !head.body.off ? [["", head.body.kind ?? "garden"]] : []);
    const status = read === undefined ? "loading" : "ok";
    if (owner === me()) {
      const hidden = shown.hidden;
      const site = hidden?.body.kind === "garden" ? mySite(hidden.id) : mySite();
      return { status, owner, site, card, profile, plots, hidden };
    }
    return { status, owner, site: head ? versionOf(p, owner, head) : null, card, profile, plots };
  };
  const versionsNow = (): Version[] =>
    personOf(me())
      .indexes.map((index): Version => {
        const site = versionOf(personOf(me()), me(), index);
        const home = site && !site.off ? site.pages[site.root] : undefined;
        const heading = home?.blocks.find((b) => b.type === "heading");
        const title = site && !site.off ? home?.title || plain(heading?.content) || site.name || "花园" : "";
        return { id: index.cid, at: index.at, kind: "garden", off: index.body.off === true, title };
      })
      // Newest first; of two signed in the same millisecond, the later written.
      .reverse()
      .sort((a, b) => b.at - a.at);

  /** What one reading gives the snapshot: made again only after another reading. */
  const fromRead = (): FromRead => {
    if (derived && derived.read === read) return derived;
    const shown = shownNow();
    const owners = new Set([me(), ...(read?.people.keys() ?? [])]);
    const p = personOf(me());
    const last = lastOf(p, "static");
    const was = derived;
    derived = {
      read,
      shown: keptAs(was?.shown, shown),
      pub: keptAs(was?.pub, gardenPub()),
      mine: keptAs(was?.mine, mySite()),
      versions: keptAs(was?.versions, versionsNow()),
      uploads: keptAs(
        was?.uploads,
        p.indexes
          .filter((i) => i.body.kind === "static" && !i.body.off)
          .map(treeOf)
          .reverse(),
      ),
      lastUpload: keptAs(was?.lastUpload, last ? treeOf(last) : null),
      sent: keptAs(was?.sent, new Set(p.indexes.map((i) => i.cid))),
      proofs: keptAs(was?.proofs, read ? proofsOf(me()) : NO_PROOFS),
      people: keptPeople(was?.people, new Map([...owners].filter((did) => did !== "").map((did) => [did, viewOf(did, shown)]))),
    };
    return derived;
  };

  const space = (): Space | undefined => read?.space;
  // The host's word when it could be asked; else the name this device holds the person's record of.
  const handle = (): string => (space() ? (space()?.name ?? "") : (read?.named ?? ""));
  const hosted = (): boolean => ctx.city.now().resident;
  const noHost = (): Error => refusal("仅{city}居民可发布", { city: ctx.city.now().label });

  /** The card as publishing would sign it. */
  const cardToSign = (): CardRecord => {
    const p = personOf(me());
    const had = p.card?.body;
    const home = draft.pages[draft.root];
    // The name is the card's; with none, the big heading the home page starts with (V0.2's template puts the name there),
    // then the person's name in the city. Never a word in its place: a person with no name has none on their card.
    const heading = home?.blocks.find((b) => b.type === "heading" && b.props?.level === 1 && plain(b.content).trim() !== "");
    const name = (draft.profile.name.trim() || plain(heading?.content).trim() || had?.name || handle()).slice(0, 40);
    const bio = (draft.profile.bio.trim() || had?.bio || "").slice(0, 400);
    const avatar = (draft.card.avatar ?? had?.avatar) as CardRecord["avatar"];
    // What V0.2's card had besides is kept as it was: 花园 does not edit it yet.
    const kept = {
      ...(had?.direction !== undefined ? { direction: had.direction } : {}),
      ...(had?.blocks !== undefined ? { blocks: had.blocks } : {}),
    };
    return { name, bio, links: had?.links ?? [], ...(avatar ? { avatar } : {}), ...kept };
  };
  const cardChanged = (): boolean => {
    const had = personOf(me()).card?.body;
    const next = cardToSign();
    // A card names someone (site/card's name is never empty): with no name, none is signed.
    if (next.name.trim() === "") return false;
    return (
      had === undefined ||
      JSON.stringify([had.name, had.bio, had.avatar ?? null]) !== JSON.stringify([next.name, next.bio, next.avatar ?? null])
    );
  };

  const build = (): Garden => {
    const r = fromRead();
    return {
      me: me(),
      short: me(),
      read: read !== undefined,
      handle: handle(),
      hosted: hosted(),
      busy: publishing,
      shown: r.shown,
      pub: r.pub,
      mine: r.mine,
      versions: r.versions,
      uploads: r.uploads,
      lastUpload: r.lastUpload,
      cardChanged: cardChanged(),
      sent: r.sent,
      proofs: r.proofs,
      people: r.people,
      types,
      looking,
      canLook: canLook(),
      pref,
    };
  };
  const drafts = cell(draft);
  const garden = cell<Garden>(build());
  /** Tells the page: the draft, and the snapshot made again from what changed. */
  function say(): void {
    drafts.set(draft);
    garden.set(keptGarden(garden.getSnapshot(), build()));
  }

  // Opening: what this device kept, then the records.
  const opening = (async () => {
    try {
      const [drafted, local] = await Promise.all([ctx.data.read(DRAFT), ctx.data.read(LOCAL)]);
      const stored = draftFrom(drafted.find((d) => d.key === "draft")?.value);
      // The person may have typed already: what they typed wins.
      if (stored && !kept) {
        draft = stored;
        kept = !untouched(stored);
      }
      for (const { key, value } of local) {
        if (key === "pref") pref = { ...pref, ...value };
        if (key === GUIDE_KEYS.editor) unguided.delete("editor");
        if (key === GUIDE_KEYS.upload) unguided.delete("upload");
      }
      guided();
    } catch {
      // Nothing kept, or nothing granted: a new draft.
    }
    opened = true;
    await load().catch(() => undefined);
    say();
  })();

  // Records change behind the page, and files reach the city's host: projection unit + city source drive reloads.
  const cityDid = ctx.city.now().did;
  const records = ctx.projections.register(
    sliceUnit("garden.records", [
      { to: cityDid, type: "site/*", all: true },
      { to: cityDid, type: "garden/*" },
      { to: cityDid, type: "v02/link" },
    ]),
  );
  const stopRecords = records.subscribe(reload);
  const stopCity = ctx.city.source.subscribe(reload);
  ctx.effect(
    () => () => {
      stopRecords();
      stopCity();
    },
    "garden.site",
  );
  // Only a file of the person's own that waited for the host: another (a transcript, someone's picture) changes nothing here.
  ctx.effect(
    () =>
      files.watch((cid) => {
        if (read?.waiting.has(cid)) reload();
      }),
    "garden.files",
  );

  // ---- publishing ----

  /** A picture of the draft's, kept through the file service: the name it is known by from now on. */
  const keepPicture = async (src: string, out: Record<string, FileRef>): Promise<string> => {
    const got = dataUrlBytes(src);
    if (!got) throw new Error("无法读取图片");
    const kept = remember(await files.keep(got.bytes, got.type));
    out[`/media/${kept.hash}`] = kept;
    return kept.hash;
  };
  /** A file just kept, known from now on by its CID, its type and its blob reference. */
  function remember(kept: { readonly cid: string; readonly size: number; readonly type: string; readonly blob: BlobRef }): FileRef {
    const ref = { hash: kept.cid, mime: kept.type, size: kept.size };
    known.set(kept.cid, ref);
    blobs.set(kept.cid, kept.blob);
    typed(kept.cid, kept.type);
    return ref;
  }
  /** A version's list of files as its record holds it: each with its blob reference, so the host takes the file. */
  const filesBody = (listed: Readonly<Record<string, FileRef>>): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(listed).map(([path, f]) => {
        const blob = blobs.get(f.hash);
        return [path, { hash: f.hash, mime: f.mime, size: f.size, ...(blob ? { blob } : {}) }];
      }),
    );
  /** The card as signed: an avatar picture of the person's own carries its blob reference. */
  const cardBody = (): CardRecord => {
    const card = plainValue(cardToSign());
    const avatar = card.avatar;
    if (!avatar || !("file" in avatar)) return card;
    const blob = blobs.get(avatar.file.hash);
    return blob ? { ...card, avatar: { file: { ...avatar.file, blob } } } : card;
  };

  /** The pictures of a snapshot, swapped from this device's data: URLs to the names the file service gave them. */
  const withMedia = async (snap: Snapshot, listed: Record<string, FileRef>): Promise<{ snap: Snapshot; swap: Map<string, string> }> => {
    const swap = new Map<string, string>();
    const was = gardenPub()?.files ?? {};
    const media = async (src: string): Promise<string> => {
      const had = swap.get(src);
      if (had !== undefined) return had;
      const cid = await keepPicture(src, listed);
      swap.set(src, cid);
      return cid;
    };
    const named = (cid: unknown): void => {
      if (!isMedia(cid)) return;
      const ref = known.get(cid) ?? Object.values(was).find((f) => f.hash === cid);
      if (ref) listed[`/media/${cid}`] = ref;
    };
    const pages = [];
    for (const page of snap.pages) {
      const blocks: Block[] = [];
      for (const b of page.blocks) {
        const props = (b.props ?? {}) as Record<string, unknown>;
        if ((b.type === "image" || b.type === "bookmark") && typeof props.src === "string") {
          const cid = await media(props.src);
          const pic = { media: cid, w: props.w, h: props.h };
          blocks.push({
            ...b,
            props:
              b.type === "image"
                ? { ...pic, caption: props.caption, ...(props.orig ? { orig: props.orig } : {}) }
                : { ...bare(props), ...pic },
          });
        } else blocks.push(b);
        named(props.media);
        named(props.orig);
      }
      pages.push({ ...page, blocks });
    }
    let style = snap.style;
    if (style?.cover?.src) {
      const cid = await media(style.cover.src);
      style = { ...style, cover: { media: cid, w: style.cover.w, h: style.cover.h } };
    }
    named(style?.cover?.media);
    return { snap: { root: snap.root, pages, ...(style ? { style } : {}) }, swap };
  };

  /** Writes one version of the site: its pages, then the index naming them. Returns the version's id. */
  const sign = async (snap: Snapshot, listed: Record<string, FileRef>): Promise<string> => {
    const city = ctx.city.now().did;
    const p = personOf(me());
    const name = cardToSign().name;
    const ids = snap.pages.map((page) => page.id);
    const titleOf = (id: string): string => snap.pages.find((page) => page.id === id)?.title || "未命名";
    for (const [i, page] of snap.pages.entries()) {
      const home = page.id === snap.root;
      const body: PageRecord = {
        title: (page.title.trim() || (home ? name : "未命名")).slice(0, 120),
        text: blocksText(page.blocks, titleOf).slice(0, 20_000),
        order: i,
        blocks: plainValue(page.blocks),
        pageTitle: page.title,
        ...(home ? { home: true } : {}),
      };
      await Pages.put(ctx.store, { key: page.id, to: city, body });
    }
    // Pages of the last version this one no longer has are taken down; pages written some other way are left.
    const head = headOf(p);
    for (const id of head?.body.pages ?? []) if (!ids.includes(id)) await Pages.remove(ctx.store, { key: id, to: city });
    const now = await Pages.list(ctx.store, { to: city, by: me() });
    const cids = ids.map((id) => now.find((page) => page.key === id)?.cid ?? "");
    await Indexes.put(ctx.store, {
      key: "site",
      to: city,
      body: {
        kind: "garden",
        root: snap.root,
        pages: ids,
        cids,
        style: plainValue((snap.style ?? {}) as Record<string, unknown>),
        files: filesBody(listed),
      },
    });
    const index = await Indexes.list(ctx.store, { to: city, by: me(), key: "site" });
    return index[0]?.cid ?? "";
  };

  /** A refusal from the city's host in the person's words: over the quota is said as V0.2 said it. */
  const passOn = (err: unknown): Error => {
    const quota = space()?.quota;
    if (/\bfull\b/.test(said(err))) return refusal("空间不足，此服务器为你提供 {mb} MB", { mb: Math.floor((quota ?? 0) / MB) });
    return err instanceof Error ? err : new Error(said(err));
  };

  const publish = async (): Promise<PublishResult> => {
    if (publishing) return { status: "refused", reason: "busy" };
    if (!hosted()) throw noHost();
    // The site is at /@name: with no name it would have no address.
    if (handle() === "") throw new Error(NO_NAME);
    publishing = true;
    say();
    try {
      const rev = draft.rev;
      const snap = snapshot(draft, () => newId(6));
      // The site itself, without its pictures, has to go in one publish.
      const words = bytesOf({
        root: snap.root,
        pages: snap.pages.map((page) => ({ ...page, blocks: page.blocks.filter((b) => b.type !== "image") })),
      });
      if (words > TEXT_MAX) throw refusal("文字过多（{kb} KB），请分页后重新发布", { kb: Math.round(words / 1000) });
      // The person's space on the city's host: over its quota, the host would refuse every record; say so first.
      const room = await ctx.garden.mine().catch(() => undefined);
      if (room && room.used + bytesOf(snap) > room.quota)
        throw refusal("空间不足，此服务器为你提供 {mb} MB", { mb: Math.floor(room.quota / MB) });
      const listed: Record<string, FileRef> = {};
      const { snap: signed, swap } = await withMedia(snap, listed);
      let id: string;
      try {
        id = await sign(signed, listed);
        if (cardChanged()) await Cards.put(ctx.store, { key: "card", to: ctx.city.now().did, body: cardBody() });
      } catch (err) {
        throw passOn(err);
      }
      // The draft's pictures are known by their new names from now on; what was typed after this publish still counts as changed.
      const swapped = (props: Record<string, unknown>): Record<string, unknown> => {
        const cid = typeof props.src === "string" ? swap.get(props.src) : undefined;
        if (cid === undefined) return props;
        const { src: _src, ...rest } = props;
        return { ...rest, media: cid };
      };
      const pages = Object.fromEntries(
        Object.entries(draft.pages).map(([pid, page]) => [
          pid,
          { ...page, blocks: page.blocks.map((b) => (b.props ? { ...b, props: swapped(b.props as Record<string, unknown>) } : b)) },
        ]),
      );
      const rawCover = draft.style.cover;
      let cover: SiteStyle["cover"] = rawCover;
      if (rawCover && typeof rawCover.src === "string") {
        const cid = swap.get(rawCover.src);
        if (cid !== undefined) {
          const { src: _src, ...rest } = rawCover;
          cover = { ...rest, media: cid };
        }
      }
      const card = personOf(me()).card;
      draft = {
        ...draft,
        pages,
        style: { ...draft.style, ...(cover ? { cover } : {}) },
        pubRev: rev,
        based: id,
        meta: { base: { tree: id, ...(card ? { card: card.cid } : {}) } },
      };
      kept = true;
      await persist();
      await load();
      return { status: "done" };
    } finally {
      publishing = false;
      say();
    }
  };

  const unpublish = async (plot = ""): Promise<boolean> => {
    if (plot !== "") throw kitNotYet(NO_PLOTS);
    const p = personOf(me());
    const head = headOf(p);
    if (!head || head.body.off) return false;
    const city = ctx.city.now().did;
    // Taking down is a version too: it says off, and the pages go, so a reader at /@name finds nothing.
    await Indexes.put(ctx.store, { key: "site", to: city, body: { kind: head.body.kind ?? "garden", off: true } });
    for (const id of head.body.pages ?? []) await Pages.remove(ctx.store, { key: id, to: city });
    await load();
    return true;
  };

  const reshow = async (id: string): Promise<void> => {
    if (!hosted()) throw noHost();
    const p = personOf(me());
    const index = p.indexes.find((i) => i.cid === id);
    const site = index ? versionOf(p, me(), index) : null;
    if (!site || site.off) return;
    const listed: Record<string, FileRef> = { ...site.files };
    const newIdOf = await sign(
      {
        root: site.root,
        pages: Object.keys(site.pages)
          .filter((pid) => (index?.body.pages ?? []).includes(pid))
          .sort((a, b) => (index?.body.pages ?? []).indexOf(a) - (index?.body.pages ?? []).indexOf(b))
          .map((pid) => ({ id: pid, ...(site.pages[pid] as Page) })),
        style: site.style,
      },
      listed,
    );
    // The draft that went on from that version goes on from this one: same content, nothing changed.
    if (draft.based === id) {
      draft = { ...draft, based: newIdOf, meta: { ...draft.meta, base: { ...draft.meta.base, tree: newIdOf } } };
      await persist();
    }
    await load();
  };

  // ---- names ----

  const names = new Map<string, Named>();
  const resolve = async (name: string): Promise<Named> => {
    if (name !== "" && name === handle()) return { kind: "person", id: me() };
    const had = names.get(name);
    if (had) return had;
    try {
      const did = await ctx.garden.find(name);
      const got: Named = did === undefined ? { kind: "", id: "" } : { kind: "person", id: did };
      names.set(name, got);
      return got;
    } catch {
      return { kind: "offline", id: "" };
    }
  };

  // ---- link cards: the city's link service ----

  function canLook(): boolean {
    return hosted() && ctx["svc.link"] !== undefined;
  }
  const look = (id: string, on: boolean): void => {
    const next = new Set(looking);
    if (on) next.add(id);
    else next.delete(id);
    looking = next;
  };
  /** The block of the draft still at that url: changed by fn (V0.2's patchBlock). */
  const patchBlock = (id: string, url: string, fn: (b: Block) => Block): void =>
    change((d) => {
      const pid = Object.keys(d.pages).find((k) => d.pages[k]?.blocks.some((b) => b.id === id && b.props?.url === url));
      const page = pid === undefined ? undefined : d.pages[pid];
      if (pid === undefined || !page) return d;
      return { ...d, pages: { ...d.pages, [pid]: { ...page, blocks: page.blocks.map((b) => (b.id === id ? fn(b) : b)) } } };
    });

  // ---- a visitor's page at /@name ----

  const open = async (name: string): Promise<Opened> => {
    // What is not a name (/@ alone, /@did:zu:…) names no one: said at once, without asking the host.
    if (!SITE_NAME.test(name.toLowerCase())) return { owner: undefined, site: null };
    // Asked afresh each time: a name is taken, or given up, while the page is open. Rejects when the host cannot be asked.
    const owner = await ctx.garden.find(name);
    if (owner === undefined) return { owner: undefined, site: null };
    await opening;
    const p = personOf(owner);
    const head = headOf(p);
    // An uploaded site is served by the city's host under the name, each answer sandboxed (packages/garden host.ts).
    if (head && !head.body.off && head.body.kind === "static")
      return { owner, site: null, upload: { src: `/.well-known/pol-garden/site/${encodeURIComponent(name)}/`, name: cardName(p) } };
    return { owner, site: head ? versionOf(p, owner, head) : null };
  };

  return {
    sources: { draft: drafts, garden, guide },
    async change(fn, key) {
      change(fn, key);
    },
    async setHere(fn) {
      here = fn ?? (() => null);
    },
    undo: async (onWhere) => restore(past, future, onWhere),
    redo: async (onWhere) => restore(future, past, onWhere),
    async swapIn(next) {
      const got = draftFrom(next);
      if (!got) throw new Error("无法读取此文件");
      swapIn(got);
    },
    async clearDraft() {
      const last = gardenPub();
      const mine = personOf(me());
      swapIn(
        last
          ? publishedDraft(last, mine)
          : template({ name: mine.card?.body.name ?? "", bio: mine.card?.body.bio ?? "" }, newId, null, words),
      );
    },
    async useVersion(id) {
      const old = mySite(id);
      if (!old || old.off) return false;
      swapIn({ ...publishedDraft(old, personOf(me())), pubRev: draft.pubRev, based: draft.based });
      return true;
    },
    async takeTheirs() {
      // Another device published, and this one changed the draft too: take that version; this one's changes stay in undo.
      const pub = gardenPub();
      if (!pub) return;
      keep(past);
      future = [];
      lastKey = "";
      draft = publishedDraft(pub, personOf(me()));
      void persist();
      say();
    },
    async templateWords(next) {
      if (next.doing === words.doing && next.about === words.about) return;
      words = { doing: next.doing, about: next.about };
      if (kept || !untouched(draft)) return;
      draft = template(draft.profile, newId, null, words);
      say();
    },
    async setPref(key, value) {
      pref = { ...pref, [key]: value };
      say();
      await ctx.data.write(LOCAL, "pref", plainValue(pref) as ValueMap);
    },
    async startGuide() {
      unguided.add("editor");
      unguided.add("upload");
      guided();
    },
    async finishGuide(mode) {
      await ctx.data.write(LOCAL, GUIDE_KEYS[mode], { seen: true });
      unguided.delete(mode);
      guided();
    },

    load,
    publish,
    async send() {
      await load();
      return true;
    },
    unpublish,
    reshow,
    async showForm(kind) {
      if (kind === "static") throw kitNotYet(NO_UPLOAD);
      const last = lastOf(personOf(me()), "garden");
      if (last) await reshow(last.cid);
    },
    async takeName(name) {
      // The first to ask gets the name, and the city's host decides who was first: this record needs its word.
      if (!hosted()) throw noHost();
      if (!SITE_NAME.test(name)) throw new Error("网站名只限小写字母、数字和连字符");
      await Names.put(ctx.store, { key: name, to: ctx.city.now().did, body: {}, confirmed: true });
      names.delete(name);
      fresh = true;
      await load();
    },
    resolve,

    async keep(bytes, type) {
      return remember(await files.keep(bytes, type)).hash;
    },
    async fillCard(id, url, again = false) {
      // A bookmark asks for its card: title (unless the person wrote one), summary, site name. No picture: nothing fetches it.
      const link = ctx["svc.link"];
      if (looking.has(id) || !hosted() || !link) return;
      look(id, true);
      say();
      try {
        const got = await link.call("card", { url });
        const str = (v: unknown, n: number): string => (typeof v === "string" ? v.slice(0, n) : "");
        const title = str(got.title, LIMIT.title);
        const desc = str(got.desc, LIMIT.desc);
        const site = str(got.site, LIMIT.site);
        patchBlock(id, url, (b) => {
          const props = (b.props ?? {}) as Record<string, unknown>;
          return {
            ...b,
            props: {
              ...props,
              title: typeof props.title === "string" && props.title !== "" ? props.title : title,
              ...(desc ? { desc } : {}),
              ...(site ? { site } : {}),
            },
          };
        });
      } catch (err) {
        if (again) throw err;
      } finally {
        look(id, false);
        say();
      }
    },
    async imageFrom() {
      throw kitNotYet(NO_LINK_PICTURES);
    },
    async uploadSite(_list, plot = "") {
      if (!hosted()) throw noHost();
      // Keeping the files would work; no one could see the site: the host does not serve one (files.ts NO_UPLOAD).
      throw kitNotYet(plot !== "" ? NO_PLOTS : NO_UPLOAD);
    },
    open,
  };
}
