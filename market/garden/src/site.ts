// What 园地 hands to the view that came with pol (V0.2's editor and reader):
// the person's draft, kept with ctx.data on this device only until they
// publish; what they and others published, read from the records on this
// device and kept in memory, so the view never waits; and the actions. The
// compartment has no clock, no timer and no network: time is ctx.clock's,
// randomness ctx.random's, a name and a quota are the city's host's
// (ctx.garden), and every byte of a file goes through files.ts.
//
// Publishing signs the draft: each page reachable from the home page as a
// site/page (its blocks, and a plain text for readers that know no blocks),
// then a site/index naming them, then the card when it changed. With no way
// to the city these are kept here and delivered later, marked pending
// meanwhile (pol's duty, not the app's: nothing here refuses for want of a
// network).

import type { AppContext, Item, PAGE_SERVICES, Space } from "@pol/app-kit";
import type {
  Block,
  CardDraft,
  Draft,
  FileRef,
  GardenApi,
  GardenView,
  Guide,
  Named,
  Page,
  Published,
  PublishResult,
  Shown,
  SiteStyle,
  Tree,
  Unpublished,
  Version,
  Where,
} from "@pol/app-kit/views/garden";
import type { ValueMap } from "@pol/zu";
import { dataUrlBytes, toBase64 } from "./bytes.ts";
import { type Files, NO_FILES } from "./files.ts";
import { bare, blocksText, draftFrom, isMedia, plain, prune, type Snapshot, snapshot, template, untouched } from "./model.ts";
import { type CardRecord, Cards, fileRef, Indexes, type IndexRecord, type PageRecord, Pages } from "./records.ts";

export type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "garden" | "data" | "random">;

const DRAFT = "garden/draft";
const LOCAL = "garden/local";
/** The largest site, without its pictures, that one publish takes (V0.2: a record had to go in one batch). */
const TEXT_MAX = 840_000;
const MB = 1_048_576;
const UNDO_MAX = 200;
const GUIDE_KEYS = { editor: "guide-seen", upload: "guide-seen-upload" } as const;

export const NO_PREPARED =
  "prepared gardens are not carried yet: a coordinator preparing a site for someone needs the city's host to keep it";
export const NO_LINKS = "link cards are not fetched yet: the city has no link service";
export const NO_PLOTS = "other sites under a name are not served yet: the city's host serves only the garden at /@name";

const ALPHA = "abcdefghijklmnopqrstuvwxyz0123456789";
const enc = new TextEncoder();
const bytesOf = (x: unknown): number => enc.encode(JSON.stringify(x)).length;
/** A value as a record or ctx.data keeps it: no undefined anywhere. */
const plainValue = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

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
}

export function gardenOf(ctx: Ctx, files: Files): GardenApi {
  const listeners = new Set<() => void>();
  const say = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const newId = (n = 8): string => [...ctx.random.bytes(n)].map((b) => ALPHA[b % 36]).join("");
  const me = (): string => ctx.city.now().me ?? "";

  // ---- what is read ----

  let read: Read | undefined;
  let reading = false;
  let again = false;
  /** Files kept this time, by the name pages refer to them by. */
  const known = new Map<string, FileRef>();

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

  const versionOf = (p: Person, owner: string, index: Item<IndexRecord>): Published | Unpublished | null => {
    if (index.body.off) return { id: index.cid, at: index.at, by: owner, off: true, pending: index.pending };
    if (index.body.kind === "static" || index.body.root === undefined) return null;
    const pages = pagesOf(p, index);
    if (!Object.hasOwn(pages, index.body.root)) return null;
    const filesListed = listedOf(index);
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
      media: new Map(),
      files: filesListed,
      name: cardName(p),
      proofs: proofsOf(owner),
      versions: p.indexes.length,
      forks: 1,
      pending: index.pending,
    };
  };

  /** What the proof blocks show. Of V0.2's four, pol knows the city the person lives in; the rest wait for their apps' records. */
  const proofsOf = (owner: string): Published["proofs"] => {
    const city = read?.city;
    const cities = city?.residents.includes(owner) ? [{ id: city.did, name: city.label }] : [];
    return { stamps: [], cities, channels: [], programs: [] };
  };

  const listedOf = (index: Item<IndexRecord>): Record<string, FileRef> => {
    const out: Record<string, FileRef> = {};
    for (const [path, ref] of Object.entries(index.body.files ?? {})) {
      const f = fileRef(ref);
      if (f) out[path] = f;
    }
    return out;
  };
  const treeOf = (index: Item<IndexRecord>): Tree => ({
    id: index.cid,
    at: index.at,
    body: { kind: index.body.kind ?? "garden", ...(index.body.off ? { off: true } : {}), files: listedOf(index) },
  });
  /** The last version shown, not counting a take-down; of one form when `kind` is given. */
  const lastOf = (p: Person, kind = ""): Item<IndexRecord> | undefined =>
    p.indexes.filter((i) => !i.body.off && (kind === "" || (i.body.kind ?? "garden") === kind)).at(-1);

  const load = async (): Promise<void> => {
    // One reading at a time; a change that comes meanwhile is read once more after it.
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      const view = await ctx.city.refresh();
      const [cards, indexes, pages, space] = await Promise.all([
        Cards.list(ctx.store, { to: view.did, key: "card" }),
        Indexes.list(ctx.store, { to: view.did, key: "site", all: true }),
        Pages.list(ctx.store, { to: view.did, all: true }),
        // The host may run without garden: the site is still written, only the name and the quota are missing.
        ctx.garden.mine().catch(() => undefined),
      ]);
      type Building = { card: Item<CardRecord> | undefined; indexes: Item<IndexRecord>[]; pages: Map<string, Item<PageRecord>[]> };
      const people = new Map<string, Building>();
      const of = (did: string): Building => {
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
      read = {
        city: { did: view.did, label: view.label, resident: view.resident, residents: view.residents },
        people,
        space,
      };
      settleDraft();
    } finally {
      reading = false;
    }
    say();
    if (again) {
      again = false;
      await load();
    }
  };
  const reload = (): void => void load().catch(() => undefined);

  // ---- the draft: on this device only ----

  let draft: Draft = template({ name: "", bio: "" }, newId);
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
    const value = plainValue(draft) as unknown as ValueMap;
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
      if (profile.name !== draft.profile.name || profile.bio !== draft.profile.bio) draft = template(profile, newId);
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

  const pref: Record<string, unknown> = { open: {} };
  const setPref = async (k: string, v: unknown): Promise<void> => {
    pref[k] = v;
    await ctx.data.write(LOCAL, "pref", plainValue(pref) as ValueMap);
  };
  const unguided = new Set<"editor" | "upload">(["editor", "upload"]);
  const guideListeners = new Set<() => void>();
  let guiding = "editor upload";
  const guided = (): void => {
    guiding = (["editor", "upload"] as const).filter((mode) => unguided.has(mode)).join(" ");
    for (const fn of [...guideListeners]) fn();
  };
  const guide: Guide = {
    subscribe: (fn) => {
      guideListeners.add(fn);
      return () => void guideListeners.delete(fn);
    },
    get: () => guiding,
    start: () => {
      unguided.add("editor");
      unguided.add("upload");
      guided();
    },
    finish: async (mode) => {
      await ctx.data.write(LOCAL, GUIDE_KEYS[mode], { seen: true });
      unguided.delete(mode);
      guided();
    },
  };

  // Opening: what this device kept, then the records.
  void (async () => {
    try {
      const [drafts, local] = await Promise.all([ctx.data.read(DRAFT), ctx.data.read(LOCAL)]);
      const stored = draftFrom(drafts.find((d) => d.key === "draft")?.value);
      // The person may have typed already: what they typed wins.
      if (stored && !kept) {
        draft = stored;
        kept = !untouched(stored);
      }
      for (const { key, value } of local) {
        if (key === "pref") Object.assign(pref, value);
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

  // Records change behind the view: read again.
  const stop = ctx.store.watch({}, reload);
  ctx.effect(() => stop, "garden.site");

  // ---- what is published ----

  const mySite = (version = ""): Published | Unpublished | null => {
    const p = personOf(me());
    const index = version ? p.indexes.find((i) => i.cid === version) : headOf(p);
    return index ? versionOf(p, me(), index) : null;
  };
  function gardenPub(): Published | null {
    const p = personOf(me());
    const last = lastOf(p, "garden");
    const site = last ? versionOf(p, me(), last) : null;
    return site && !site.off ? site : null;
  }
  const shown = (): Shown => {
    const p = personOf(me());
    const head = headOf(p);
    if (!head) return { kind: "", off: false, hidden: null };
    if (head.body.off) {
      const last = lastOf(p);
      return { kind: "", off: true, hidden: last ? treeOf(last) : null };
    }
    return { kind: head.body.kind ?? "garden", off: false, hidden: null };
  };
  const space = (): Space | undefined => read?.space;
  const handle = (): string => space()?.name ?? "";
  const hosted = (): boolean => ctx.city.now().resident;
  const noHost = (): string => `仅${ctx.city.now().label}居民可发布`;

  /** The card as publishing would sign it. */
  const cardToSign = (): CardRecord => {
    const p = personOf(me());
    const had = p.card?.body;
    const home = draft.pages[draft.root];
    // The name is the card's; with none, the big heading the home page starts with (V0.2's template puts the name there).
    const heading = home?.blocks.find((b) => b.type === "heading" && b.props?.level === 1 && plain(b.content).trim() !== "");
    const name = (draft.profile.name.trim() || plain(heading?.content).trim() || had?.name || handle() || "园地").slice(0, 40);
    const bio = (draft.profile.bio.trim() || had?.bio || "").slice(0, 400);
    const avatar = (draft.card.avatar ?? had?.avatar) as CardRecord["avatar"];
    return { name, bio, links: had?.links ?? [], ...(avatar ? { avatar } : {}) };
  };
  const cardChanged = (): boolean => {
    const had = personOf(me()).card?.body;
    const next = cardToSign();
    return (
      had === undefined ||
      JSON.stringify([had.name, had.bio, had.avatar ?? null]) !== JSON.stringify([next.name, next.bio, next.avatar ?? null])
    );
  };

  /** A picture of the draft's, kept through the file service: the name it is known by from now on. */
  const keepPicture = async (src: string, out: Record<string, FileRef>): Promise<string> => {
    const got = dataUrlBytes(src);
    if (!got) throw new Error("无法读取图片");
    const kept = await files.keep(got.bytes, got.type);
    const ref = { hash: kept.cid, mime: kept.type, size: kept.size };
    known.set(kept.cid, ref);
    out[`/media/${kept.cid}`] = ref;
    return kept.cid;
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
        files: plainValue(listed),
      },
    });
    const index = await Indexes.list(ctx.store, { to: city, by: me(), key: "site" });
    return index[0]?.cid ?? "";
  };

  /** A refusal from the city's host in the person's words: over the quota is said as V0.2 said it. */
  const passOn = (err: unknown): Error => {
    const quota = space()?.quota;
    if (/\bfull\b/.test(said(err))) return new Error(`空间不足，此服务器为你提供 ${Math.floor((quota ?? 0) / MB)} MB`);
    return err instanceof Error ? err : new Error(said(err));
  };

  const publish = async (): Promise<PublishResult> => {
    if (publishing) return { status: "refused", reason: "busy" };
    if (me() === "") throw new Error("请先解锁身份");
    if (!hosted()) throw new Error(noHost());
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
      if (words > TEXT_MAX) throw new Error(`文字过多（${Math.round(words / 1000)} KB），请分页后重新发布`);
      // The person's space on the city's host: over its quota, the host would refuse every record; say so first.
      const room = await ctx.garden.mine().catch(() => undefined);
      if (room && room.used + bytesOf(snap) > room.quota) throw new Error(`空间不足，此服务器为你提供 ${Math.floor(room.quota / MB)} MB`);
      const listed: Record<string, FileRef> = {};
      const { snap: signed, swap } = await withMedia(snap, listed);
      let id: string;
      try {
        id = await sign(signed, listed);
        if (cardChanged()) await Cards.put(ctx.store, { key: "card", to: ctx.city.now().did, body: plainValue(cardToSign()) });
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
      const cover = draft.style.cover
        ? (swapped(draft.style.cover as unknown as Record<string, unknown>) as unknown as SiteStyle["cover"])
        : undefined;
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
    if (plot !== "") throw new Error(NO_FILES);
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
    if (!hosted()) throw new Error(noHost());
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

  const versions = (): Version[] =>
    personOf(me())
      .indexes.map((index): Version => {
        const site = versionOf(personOf(me()), me(), index);
        const home = site && !site.off ? site.pages[site.root] : undefined;
        const heading = home?.blocks.find((b) => b.type === "heading");
        const title = site && !site.off ? home?.title || plain(heading?.content) || site.name || "园地" : "";
        return { id: index.cid, at: index.at, kind: "garden", off: index.body.off === true, title };
      })
      // Newest first; of two signed in the same millisecond, the later written.
      .reverse()
      .sort((a, b) => b.at - a.at);

  const useVersion = (id: string): boolean => {
    const old = mySite(id);
    if (!old || old.off) return false;
    swapIn({ ...publishedDraft(old, personOf(me())), pubRev: draft.pubRev, based: draft.based });
    return true;
  };

  // ---- other people's gardens, and names ----

  const names = new Map<string, Named>();
  const known_ = (name: string): Named | null => {
    if (name !== "" && name === handle()) return { kind: "person", id: me() };
    return names.get(name) ?? null;
  };
  const resolve = async (name: string): Promise<Named> => {
    const had = known_(name);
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

  const viewOf = (key: string): GardenView => {
    const owner = key;
    const p = personOf(owner);
    const head = headOf(p);
    const card = p.card ? { id: p.card.cid, body: p.card.body } : null;
    const profile = p.card ? { name: p.card.body.name, bio: p.card.body.bio } : {};
    const plots = new Map<string, "garden" | "static">(head && !head.body.off ? [["", head.body.kind ?? "garden"]] : []);
    const status = read === undefined ? "loading" : "ok";
    if (owner === me()) {
      const hidden = shown().hidden;
      const site = hidden?.body.kind === "garden" ? mySite(hidden.id) : mySite();
      return { status, owner, site, card, profile, plots, hidden };
    }
    return { status, owner, site: head ? versionOf(p, owner, head) : null, card, profile, plots };
  };

  /** Pictures fetched through the file service this time, as data: URLs; "" while one is being fetched or could not be. */
  const pictures = new Map<string, string>();
  const want = (hash: string): void => {
    if (!hash || pictures.has(hash)) return;
    pictures.set(hash, "");
    void files
      .read(hash)
      .then(({ bytes, type }) => {
        pictures.set(hash, `data:${type};base64,${toBase64(bytes)}`);
        say();
      })
      .catch(() => undefined);
  };

  const notYet = (why: string) => async (): Promise<never> => {
    throw new Error(why);
  };

  return {
    me: me(),
    short: me(),
    pref,
    setPref,
    guide,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    draft: () => draft,
    change,
    setHere: (fn) => {
      here = fn ?? (() => null);
    },
    undo: (onWhere) => restore(past, future, onWhere),
    redo: (onWhere) => restore(future, past, onWhere),
    swapIn: (next) => {
      const got = draftFrom(next);
      if (!got) throw new Error("无法读取此文件");
      swapIn(got);
    },
    async clearDraft() {
      const last = gardenPub();
      const mine = personOf(me());
      swapIn(last ? publishedDraft(last, mine) : template({ name: mine.card?.body.name ?? "", bio: mine.card?.body.bio ?? "" }, newId));
    },
    profile: () => draft.profile,
    setProfile: (profile) => change((d) => ({ ...d, profile }), "profile"),
    card: () => draft.card,
    setCard: (card: CardDraft) => change((d) => ({ ...d, card }), "card"),
    cardChanged,

    mySite,
    gardenPub,
    shown,
    versions,
    useVersion,
    gardenOf: viewOf,
    load: () => reload(),
    sentHere: () => new Set(personOf(me()).indexes.map((i) => i.cid)),
    proofPreview: () => proofsOf(me()),
    checked: () => read !== undefined,
    publicationReady: () => read !== undefined,
    editorHome: () => "garden/edit",
    handle,
    known: known_,
    resolve,
    online: () => true,
    busy: () => publishing,
    hosted,
    publish,
    async send() {
      await load();
      return true;
    },
    async resume() {
      await load();
    },
    unfinished: () => false,
    takeTheirs() {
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
    unpublish,
    reshow,
    async showForm(kind) {
      if (kind === "static") throw new Error(NO_FILES);
      const last = lastOf(personOf(me()), "garden");
      if (last) await reshow(last.cid);
    },

    async keep(bytes, type) {
      const got = await files.keep(bytes, type);
      known.set(got.cid, { hash: got.cid, mime: got.type, size: got.size });
      return got.cid;
    },
    media(hash) {
      const src = pictures.get(hash);
      if (src === undefined) want(hash);
      return src ?? "";
    },
    want,
    fileUrl: () => "",

    canLook: () => false,
    looking: () => false,
    fillCard: async () => {},
    imageFrom: notYet(NO_LINKS),
    syncState: () => ({ state: "", why: "", theirs: null }),
    syncOn: () => false,
    syncNow: async () => {},
    keepTheirs: async () => {},
    keepMine: async () => {},
    prepared: () => null,
    preparedReady: () => true,
    preparedError: () => "",
    preparedPublic: () => false,
    preparedShown: shown,
    loadPrepared: async () => {},
    publishPrepared: notYet(NO_PREPARED),
    editPrepared: notYet(NO_PREPARED),
    hidePrepared: notYet(NO_PREPARED),
    uploadVersions: () =>
      personOf(me())
        .indexes.filter((i) => i.body.kind === "static" && !i.body.off)
        .map(treeOf)
        .reverse(),
    lastUpload: () => {
      const last = lastOf(personOf(me()), "static");
      return last ? treeOf(last) : null;
    },
    async uploadSite(list, plot = "") {
      if (!hosted()) throw new Error(noHost());
      if (plot !== "") throw new Error(NO_PLOTS);
      // Each file is kept by the file service; the version lists them by path.
      const listed: Record<string, FileRef> = {};
      for (const f of list) {
        const got = await files.keep(f.bytes, f.type);
        listed[f.path] = { hash: got.cid, mime: got.type, size: got.size };
      }
      if (!listed["/index.html"]) throw new Error("根目录需要 index.html");
      await Indexes.put(ctx.store, { key: "site", to: ctx.city.now().did, body: { kind: "static", files: plainValue(listed) } });
      await load();
    },
  } satisfies GardenApi & { readonly short: string };
}
