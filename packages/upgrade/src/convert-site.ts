import type { ValueMap } from "@pol/zu";
import type { ConvertContext } from "./convert.ts";
import { bodyOf, byTime, type Corpus, type Kept, ofType } from "./corpus.ts";
import type { Prepared } from "./prepared.ts";
import { blobCidOf, blobRefOf, standIn } from "./records.ts";

/** The V0.2 types read here, besides id/profile and site/card (convert.ts). */
export const SITE_CONVERTED: readonly string[] = ["site/tree", "id/handle"];
/** The V0.3 types a person signs for their site and name. */
export const SITE_WRITES = ["site/page", "site/index", "garden/name", "pod/show", "pod/episode"] as const;

/** V0.3's names (packages/garden host.ts NAME, RESERVED), and V0.2's reserved ones (server/names.py RESERVED). */
export const NAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/;
const RESERVED: ReadonlySet<string> = new Set([
  ...["admin", "city", "pol", "polis", "root", "www", "zu"],
  ...["administrator", "system", "official", "support", "help", "security", "operator", "moderator"],
  ...["sibian", "sibian-os", "garden", "api", "null", "undefined", "vite", "fs", "id", "react-refresh"],
]);
const HEX = /^[0-9a-f]{64}$/;
const PAGE_ID = /^[0-9a-z]{1,16}$/;
const PATH = /^\/[A-Za-z0-9._~/-]{0,299}$/;

type Add = (r: Kept, author: string, type: string, key: string, body: ValueMap, from?: readonly string[]) => void;
type Put = (author: string, type: string, key: string, body: ValueMap, from: readonly string[]) => void;
type Provenance = (r: Kept, cut: ReadonlySet<string>) => ValueMap;

interface SiteCarrying {
  readonly corpus: Corpus;
  readonly ctx: ConvertContext;
  readonly open: (list: readonly Kept[]) => Kept[];
  readonly add: Add;
  readonly put: Put;
  readonly provenance: Provenance;
  readonly nameOf: (author: string) => string;
}

const isMap = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const cidOf = (hash: string): string => blobCidOf(hash).toString();

function currentTree(list: readonly Kept[]): Kept | undefined {
  const replaced = new Set(list.flatMap((r) => r.rec.e.links));
  return list
    .filter((r) => !replaced.has(r.id))
    .sort(byTime)
    .at(-1);
}

function renamed(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(renamed);
  if (!isMap(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(value)) {
    if (typeof x === "number") out[k] = Number.isFinite(x) ? Math.round(x) : 0;
    else out[k] = (k === "media" || k === "orig") && typeof x === "string" && HEX.test(x) ? cidOf(x) : renamed(x);
  }
  return out;
}

function filesOf(files: unknown, cut: Set<string>): ValueMap {
  const out: ValueMap = {};
  for (const [path, f] of Object.entries(isMap(files) ? files : {})) {
    if (!PATH.test(path) || !isMap(f) || typeof f.hash !== "string" || !HEX.test(f.hash)) {
      cut.add("files");
      continue;
    }
    const mime = typeof f.mime === "string" && f.mime !== "" ? f.mime : "application/octet-stream";
    const size = typeof f.size === "number" && Number.isSafeInteger(f.size) && f.size > 0 ? f.size : 0;
    if (size === 0) {
      cut.add("files");
      continue;
    }
    const cid = cidOf(f.hash);
    const at = path === `/media/${f.hash}` ? `/media/${cid}` : path;
    out[at] = { hash: cid, mime, size, blob: blobRefOf({ hash: f.hash, mime, size }) };
  }
  return out;
}

const plain = (content: unknown): string =>
  Array.isArray(content) ? content.map((r) => (isMap(r) && typeof r.text === "string" ? r.text : "")).join("") : "";

function blocksText(blocks: readonly Record<string, unknown>[], titleOf: (id: string) => string): string {
  let num = 0;
  return blocks
    .map((b) => {
      num = b.type === "numberedListItem" ? num + 1 : 0;
      const props = isMap(b.props) ? b.props : {};
      const x = plain(b.content);
      switch (b.type) {
        case "heading":
          return `${"#".repeat(Number(props.level ?? 2) || 2)} ${x}`;
        case "bulletListItem":
          return `- ${x}`;
        case "numberedListItem":
          return `${num}. ${x}`;
        case "checkListItem":
          return `${props.checked ? "[x] " : "[ ] "}${x}`;
        case "quote":
          return `> ${x}`;
        case "codeBlock":
          return `\`\`\`\n${x}\n\`\`\``;
        case "divider":
          return "---";
        case "pageLink":
          return titleOf(String(props.pageId));
        case "video":
        case "bookmark":
          return String(props.url ?? "");
        case "image":
          return String(props.caption ?? "");
        default:
          return x;
      }
    })
    .join("\n\n");
}

function namesOf(claims: readonly Kept[]): Map<string, Kept> {
  const owner = new Map<string, string>();
  const held = new Map<string, Kept>();
  for (const r of [...claims].sort(byTime)) {
    const who = r.author;
    if (who === null) continue;
    const n = bodyOf(r).name;
    if (typeof n !== "string") continue;
    const had = held.get(who);
    const hadName = had ? (bodyOf(had).name as string) : undefined;
    if (n === "") {
      if (hadName !== undefined) owner.delete(hadName);
      held.delete(who);
      continue;
    }
    if (owner.has(n) && owner.get(n) !== who) continue;
    if (hadName !== undefined && hadName !== n) owner.delete(hadName);
    owner.set(n, who);
    held.set(who, r);
  }
  return held;
}

export function carrySites(c: SiteCarrying): void {
  const { corpus, ctx, open, add, provenance } = c;
  const only = (author: string): boolean => !ctx.members || ctx.members.has(author);

  for (const [author, r] of namesOf(open(ofType(corpus, "id/handle")))) {
    const name = bodyOf(r).name as string;
    if (!only(author) || !NAME.test(name) || RESERVED.has(name)) continue;
    add(r, author, "garden/name", name, { v02: provenance(r, new Set()) });
  }

  const trees = new Map<string, Kept[]>();
  const shows = new Map<string, Kept[]>();
  for (const r of open(ofType(corpus, "site/tree"))) {
    const b = bodyOf(r);
    const plot = typeof b.plot === "string" ? b.plot : "";
    const into = plot === "" ? trees : plot === PODCAST ? shows : undefined;
    into?.set(r.author as string, [...(into.get(r.author as string) ?? []), r]);
  }
  for (const [author, list] of shows) {
    const r = currentTree(list);
    if (r && only(author) && bodyOf(r).off !== true && bodyOf(r).kind === "podcast") carryShow(c, author, r);
  }
  const prepared = ctx.prepared === "unknown" ? undefined : (ctx.prepared ?? new Map<string, Prepared>());
  for (const g of prepared?.values() ?? []) {
    for (const x of preparedRecords(g, c.nameOf(g.owner))) c.put(g.owner, x.type, x.key, x.body, [g.revision]);
  }
  for (const [author, list] of trees) {
    if (!only(author) || prepared === undefined || prepared.has(author)) continue;
    const r = currentTree(list);
    if (!r) continue;
    const b = bodyOf(r);
    if (b.off === true) continue;
    const cut = new Set<string>();
    if (b.kind === "static") {
      if ("document" in b) cut.add("document");
      const files = filesOf(b.files, cut);
      if (Object.keys(files).length === 0) continue;
      add(r, author, "site/index", "site", { kind: "static", files, v02: provenance(r, cut) });
      continue;
    }
    if (b.kind !== "garden" || !isMap(b.site)) continue;
    const garden = gardenOf(b.site, b.files, c.nameOf(author));
    if (!garden) continue;
    for (const x of garden.cut) cut.add(x);
    for (const page of garden.pages) add(r, author, "site/page", page.key, { ...page.body, v02: provenance(r, new Set()) });
    add(r, author, "site/index", "site", { ...garden.index, v02: provenance(r, cut) });
  }
}

function preparedRecords(g: Prepared, owner: string): { type: string; key: string; body: ValueMap }[] {
  const garden = gardenOf(g.site, (g.site as { files?: unknown }).files, owner);
  if (!garden) return [];
  const v02 = (cut: ReadonlySet<string>): ValueMap => ({ id: g.revision, at: g.at, ...(cut.size > 0 ? { cut: [...cut].sort() } : {}) });
  return [
    ...garden.pages.map((page) => ({ type: "site/page", key: page.key, body: { ...page.body, v02: v02(new Set()) } })),
    { type: "site/index", key: "site", body: { ...garden.index, v02: v02(new Set([...garden.cut, "html"])) } },
  ];
}

function gardenOf(
  site: Record<string, unknown>,
  files: unknown,
  owner: string,
): { pages: { key: string; body: ValueMap }[]; index: ValueMap; cut: Set<string> } | undefined {
  const cut = new Set<string>();
  const listed: Record<string, unknown>[] = Array.isArray(site.pages)
    ? site.pages.filter(isMap)
    : isMap(site.pages)
      ? Object.entries(site.pages).flatMap(([id, p]) => (isMap(p) ? [{ ...p, id }] : []))
      : [];
  const pages = listed.filter((p) => typeof p.id === "string" && PAGE_ID.test(p.id) && Array.isArray(p.blocks));
  if (pages.length < listed.length) cut.add("pages");
  const root = typeof site.root === "string" ? site.root : "";
  if (!pages.some((p) => p.id === root)) return undefined;
  const titleOf = (id: string): string => {
    const t = pages.find((p) => p.id === id)?.title;
    return typeof t === "string" && t.trim() !== "" ? t : "未命名";
  };
  const out: { key: string; body: ValueMap }[] = [];
  pages.forEach((page, i) => {
    const id = page.id as string;
    const home = id === root;
    const title = typeof page.title === "string" ? page.title : "";
    const rawBlocks: readonly unknown[] = Array.isArray(page.blocks) ? page.blocks : [];
    const blocks = rawBlocks.filter(isMap).slice(0, 2000);
    if (blocks.length < rawBlocks.length) cut.add("blocks");
    out.push({
      key: id,
      body: {
        title: (title.trim() || (home ? owner || "花园" : "未命名")).slice(0, 120),
        text: blocksText(blocks, titleOf).slice(0, 20_000),
        order: i,
        blocks: renamed(blocks) as ValueMap[],
        pageTitle: title.slice(0, 200),
        ...(home ? { home: true } : {}),
      },
    });
  });
  const index: ValueMap = {
    kind: "garden",
    root,
    pages: out.map((p) => p.key),
    style: (isMap(site.style) ? renamed(site.style) : {}) as ValueMap,
    files: filesOf(files, cut),
  };
  return { pages: out, index, cut };
}

/** A card's avatar: a drawn one as it is, a picture of the person's own named by its CID with its blob reference. */
export function avatarOf(value: unknown): ValueMap | undefined {
  if (!isMap(value)) return undefined;
  if (typeof value.style === "string" && typeof value.seed === "string" && /^[A-Za-z0-9]{1,32}$/.test(value.seed))
    return { style: value.style.slice(0, 40), seed: value.seed };
  const f = value.file;
  if (!isMap(f) || typeof f.hash !== "string" || !HEX.test(f.hash) || typeof f.mime !== "string") return undefined;
  const size = typeof f.size === "number" && Number.isSafeInteger(f.size) && f.size > 0 ? f.size : 0;
  if (size === 0) return undefined;
  return { file: { hash: cidOf(f.hash), mime: f.mime, size, blob: blobRefOf({ hash: f.hash, mime: f.mime, size }) } };
}

/** A card's blocks, as V0.2's card keeps them (lib/card-core.ts): text { title, text } and links { title, links }. */
export function cardBlocksOf(value: unknown, cut: Set<string>): ValueMap[] {
  const out: ValueMap[] = [];
  for (const block of Array.isArray(value) ? value : []) {
    if (!isMap(block)) continue;
    const title = typeof block.title === "string" ? block.title.slice(0, 80) : "";
    if (block.type === "text" && typeof block.text === "string") out.push({ type: "text", title, text: block.text.slice(0, 2000) });
    else if (block.type === "links" && Array.isArray(block.links)) {
      const links = block.links
        .filter(isMap)
        .filter((l) => typeof l.url === "string" && /^https?:\/\//.test(l.url))
        .slice(0, 20)
        .map((l) => ({ title: typeof l.title === "string" ? l.title.slice(0, 80) : "", url: (l.url as string).slice(0, 2000) }));
      out.push({ type: "links", title, links });
    } else cut.add("blocks");
    if (out.length === 20) break;
  }
  return out;
}

function hashOfBlobRef(ref: unknown): string | undefined {
  if (!isMap(ref) || ref.$type !== "blob") return undefined;
  const cid = ref.ref as { bytes?: Uint8Array } | undefined;
  const bytes = cid?.bytes;
  if (!(bytes instanceof Uint8Array) || bytes.length !== 36) return undefined;
  return [...bytes.subarray(4)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Every blob reference in a body: the files a site or a card names. */
export function blobRefsIn(value: unknown, out: Map<string, { hash: string; size: number; mime: string }> = new Map()) {
  if (Array.isArray(value)) for (const x of value) blobRefsIn(x, out);
  else if (isMap(value)) {
    const hash = hashOfBlobRef(value);
    if (hash !== undefined) {
      out.set(hash, { hash, size: Number(value.size), mime: String(value.mime) });
      return out;
    }
    for (const x of Object.values(value)) blobRefsIn(x, out);
  }
  return out;
}

const PODCAST = "podcast";
const LANG = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

function fileAt(files: unknown, path: unknown): ValueMap | undefined {
  if (typeof path !== "string" || !isMap(files)) return undefined;
  const f = files[path];
  if (!isMap(f) || typeof f.hash !== "string" || !HEX.test(f.hash) || typeof f.mime !== "string") return undefined;
  const size = typeof f.size === "number" && Number.isSafeInteger(f.size) && f.size > 0 ? f.size : 0;
  if (size === 0) return undefined;
  return {
    path: path.slice(0, 300),
    hash: f.hash,
    mime: f.mime,
    size,
    cid: cidOf(f.hash),
    blob: blobRefOf({ hash: f.hash, mime: f.mime, size }),
  };
}

function carryShow(c: SiteCarrying, author: string, r: Kept): void {
  const b = bodyOf(r);
  const show = isMap(b.show) ? b.show : {};
  const cut = new Set<string>();
  const str = (v: unknown, max: number, field: string): string => {
    const x = typeof v === "string" ? v.trim() : "";
    if (x.length > max) cut.add(field);
    return x.slice(0, max);
  };
  const title = str(show.title, 80, "title") || "播客";
  const cover = fileAt(b.files, show.cover);
  const lang = typeof show.lang === "string" && LANG.test(show.lang) ? show.lang : "";
  const body: ValueMap = {
    title,
    about: str(show.about, 2000, "about"),
    ...(str(show.author, 200, "author") ? { author: str(show.author, 200, "author") } : {}),
    ...(str(show.email, 254, "email") ? { email: str(show.email, 254, "email") } : {}),
    ...(lang ? { lang } : {}),
    ...(str(show.category, 40, "category") ? { category: str(show.category, 40, "category") } : {}),
    ...(typeof show.explicit === "boolean" ? { explicit: show.explicit } : {}),
    ...(cover ? { cover } : {}),
    ...(str(show.guid, 100, "guid") ? { guid: str(show.guid, 100, "guid") } : {}),
  };
  c.add(r, author, "pod/show", PODCAST, { ...body, v02: c.provenance(r, cut) });
  const did = c.ctx.successor(author) ?? standIn(author);
  const whole = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : undefined);
  for (const e of Array.isArray(b.episodes) ? b.episodes.filter(isMap) : []) {
    const guid = typeof e.guid === "string" && /^[A-Za-z0-9-]{1,80}$/.test(e.guid) ? e.guid : "";
    const at = whole(e.at);
    const ecut = new Set<string>();
    const name = typeof e.title === "string" ? e.title.trim() : "";
    if (guid === "" || at === undefined || name === "") continue;
    const file = fileAt(b.files, e.file);
    if (e.file !== undefined && !file) ecut.add("file");
    const type = e.type === "full" || e.type === "trailer" || e.type === "bonus" ? e.type : undefined;
    const notes = typeof e.notes === "string" ? e.notes : "";
    if (notes.length > 4000) ecut.add("notes");
    c.add(r, author, "pod/episode", `v02-${guid}`, {
      show: `${did}~${PODCAST}`,
      title: name.slice(0, 120),
      about: notes.slice(0, 4000),
      at,
      ...(whole(e.dur) !== undefined ? { dur: whole(e.dur) as number } : {}),
      ...(whole(e.n) !== undefined ? { n: whole(e.n) as number } : {}),
      ...(whole(e.season) !== undefined ? { season: whole(e.season) as number } : {}),
      ...(type ? { type } : {}),
      ...(file ? { file } : {}),
      v02: c.provenance(r, ecut),
    });
  }
}
