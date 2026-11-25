// The record types of the city's archive, shared by the apps that add to it
// or read it (档案馆, 广场, 录制, 现场, 回声…).
//
//   arc/item   by who added it, to the city; key: the item's own key
//   arc/hide   by a curator or coordinator, to the city; key: the item's ref
//   arc/file   by who added it, to the city; key: the item's own key. A
//              picture or a document (PDF, PPTX), its bytes kept by the
//              city's file service and named here by content id.
//   arc/mark   by whoever may, to the city; key: the item's ref. Open, hide,
//              drop (delete), or mine (only its author and coordinators see
//              it). Who may is judged where it is read (档案馆's logic).
//
// A link or a note is an arc/item; a picture or a document is an arc/file,
// so the apps that read arc/item see only what they know how to draw.

import type { CityView } from "@pol/contract/city";
import type { HeldRecord } from "@pol/contract/records";
import type { BlobRef } from "@pol/zu";
import type { AppServices } from "../context.ts";
import { type Item, record } from "../record.ts";
import { type Infer, type Schema, s } from "../schema.ts";
import { ref } from "./events.ts";
import { parseHeld, readV02, type V02Archive, v02FromHeld } from "./v02.ts";

/**
 * A blob reference (specs/data-model.md "`blob` Type"), as ctx.files.put gives it in `ref`. A record that holds
 * one is what lets the city's host take the file, so a body that names a file by `cid` carries it in `blob` too.
 */
export const blobSchema: Schema<BlobRef> = {
  is: (x): x is BlobRef => {
    if (x === null || typeof x !== "object" || Array.isArray(x)) return false;
    const b = x as Record<string, unknown>;
    return b.$type === "blob" && typeof b.mime === "string" && b.ref !== null && typeof b.ref === "object";
  },
};

const ItemBody = s.object({
  kind: s.oneOf("link", "note"),
  title: s.text(120),
  /** For a link: where it points, http(s). */
  url: s.optional(s.string(2000)),
  /** For a note: what it says. */
  text: s.optional(s.string(20_000)),
  /** The event it belongs to, as a ref; none when it belongs to the city at large. */
  event: s.optional(s.string(600)),
  tags: s.optional(s.array(s.string(40), 12)),
  /** A link's caption, in its adder's words (V0.2's body of a link). */
  about: s.optional(s.string(1000)),
  /** A link's card: what the page says of itself, and the site's name. */
  desc: s.optional(s.string(400)),
  site: s.optional(s.string(80)),
  /** A link's card picture. */
  pic: s.optional(
    s.object({ cid: s.string(200), type: s.string(80), size: s.int(), w: s.int(), h: s.int(), blob: s.optional(blobSchema) }),
  ),
  /** Only its author and the coordinators of the city it belongs to see it. */
  private: s.optional(s.boolean()),
  /** Who shared it, when not its adder: a person of the city, or a name (with a link, maybe). */
  sharer: s.optional(s.object({ by: s.optional(s.string(600)), who: s.optional(s.string(40)), url: s.optional(s.string(500)) })),
  /** The items it was made from (minutes, a poster), as refs. */
  from: s.optional(s.array(s.string(600), 60)),
});
export type Material = Infer<typeof ItemBody>;

export const Materials = record("arc/item", ItemBody);
export const Hidden = record("arc/hide", s.object({}));

/** Bytes kept by the city's file service, by content id; `blob` is the reference that lets the host take them. */
const FileRef = s.object({
  cid: s.string(200),
  type: s.string(120),
  size: s.int(),
  name: s.optional(s.string(120)),
  blob: s.optional(blobSchema),
});
/** A picture kept by the city's file service, and its size in pixels. */
const PicRef = s.object({ cid: s.string(200), type: s.string(80), size: s.int(), w: s.int(), h: s.int(), blob: s.optional(blobSchema) });

const FileBody = s.object({
  kind: s.oneOf("image", "file"),
  title: s.text(120),
  /** The caption, in its adder's words. */
  about: s.optional(s.string(1000)),
  /** The picture itself, or the document. */
  file: FileRef,
  /** A picture's size; a document's first page. */
  w: s.optional(s.int()),
  h: s.optional(s.int()),
  pages: s.optional(s.int()),
  cover: s.optional(PicRef),
  event: s.optional(s.string(600)),
  private: s.optional(s.boolean()),
  sharer: s.optional(s.object({ by: s.optional(s.string(600)), who: s.optional(s.string(40)), url: s.optional(s.string(500)) })),
  from: s.optional(s.array(s.string(600), 60)),
});
export type FileMaterial = Infer<typeof FileBody>;
export const FileMaterials = record("arc/file", FileBody);

/** How an item stands: open, hidden, deleted, or only for its author and the coordinators (mine). */
export const Marks = record("arc/mark", s.object({ to: s.oneOf("open", "hide", "drop", "mine") }));

/** Fold the visible archive items synchronously from a held record slice (pure, no store queries). */
export function archiveFromHeld(held: readonly HeldRecord[], city: CityView, v02?: V02Archive): Item<Material>[] {
  const old = v02 ?? v02FromHeld(held, city.did);
  const real = parseHeld(held, Materials, city.did);
  const hidden = parseHeld(held, Hidden, city.did);
  const marks = parseHeld(held, Marks, city.did);
  const items = old.with(Materials, real).map((item): Item<Material> => {
    const was = item.body.event;
    const event = was === undefined ? was : old.here(was);
    return event === undefined || event === was ? item : { ...item, body: { ...item.body, event } };
  });
  const inOffice = new Set([...city.holders.curator, ...city.holders.coordinator]);
  const coordinators = new Set(city.holders.coordinator);
  const gone = new Set(hidden.filter((h) => inOffice.has(h.by)).map((h) => h.key));
  const authors = new Map(items.map((item) => [ref(item.by, item.key), item.by]));
  for (const mark of marks) {
    if (mark.body.to === "open") continue;
    const byAuthor = authors.get(mark.key) === mark.by;
    const byCoordinator = coordinators.has(mark.by) && mark.body.to !== "mine";
    if (byAuthor || byCoordinator) gone.add(mark.key);
  }
  return items.filter((item) => item.archived === true || (item.body.private !== true && !gone.has(ref(item.by, item.key))));
}

/** Fold visible archive files (`arc/file`) synchronously from a held record slice (pure, no store queries). */
export function archiveFilesFromHeld(held: readonly HeldRecord[], city: CityView, v02?: V02Archive): Item<FileMaterial>[] {
  const old = v02 ?? v02FromHeld(held, city.did);
  const real = parseHeld(held, FileMaterials, city.did);
  const hidden = parseHeld(held, Hidden, city.did);
  const marks = parseHeld(held, Marks, city.did);
  const files = old.with(FileMaterials, real).map((f): Item<FileMaterial> => {
    const was = f.body.event;
    const event = was === undefined ? was : old.here(was);
    return event === undefined || event === was ? f : { ...f, body: { ...f.body, event } };
  });
  const inOffice = new Set([...city.holders.curator, ...city.holders.coordinator]);
  const coordinators = new Set(city.holders.coordinator);
  const gone = new Set(hidden.filter((h) => inOffice.has(h.by)).map((h) => h.key));
  const authors = new Map(files.map((f) => [ref(f.by, f.key), f.by]));
  for (const mark of marks) {
    if (mark.body.to === "open") continue;
    if (authors.get(mark.key) === mark.by || (coordinators.has(mark.by) && mark.body.to !== "mine")) gone.add(mark.key);
  }
  return files.filter((f) => f.archived === true || (f.body.private !== true && !gone.has(ref(f.by, f.key))));
}

/**
 * The archive as people see it: everything added, less what someone in office hid. Newest first. What the city
 * keeps from V0.2 (kinds/v02.ts) is in it until its author adds it again, marked `archived`: nobody hides it, and its
 * event is the ref of where that event is now. `v02` is that archive when the caller has read it already, with the
 * readings of arc/item, following ev/event and arc/item (readV02's `read` and `follow`).
 */
export async function readArchive(store: AppServices["store"], city: CityView, v02?: V02Archive): Promise<Item<Material>[]> {
  const [real, hidden, marks, old] = await Promise.all([
    Materials.list(store, { to: city.did }),
    Hidden.list(store, { to: city.did }),
    Marks.list(store, { to: city.did }),
    v02 ?? readV02(store, city.did, ["arc/item"], ["ev/event", "arc/item"]),
  ]);
  // An item put into an event the city kept from V0.2 follows it to the record its host signed again.
  const items = old.with(Materials, real).map((item): Item<Material> => {
    const was = item.body.event;
    const event = was === undefined ? was : old.here(was);
    return event === undefined || event === was ? item : { ...item, body: { ...item.body, event } };
  });
  const inOffice = new Set([...city.holders.curator, ...city.holders.coordinator]);
  const coordinators = new Set(city.holders.coordinator);
  const gone = new Set(hidden.filter((h) => inOffice.has(h.by)).map((h) => h.key));
  // 档案馆's own marks (arc/mark, keyed by the item's ref): what its author put away, hid or keeps to themselves,
  // and what a coordinator in office hid or put away, is not for the city's other pages either. The newest
  // mark of each signer is the one that stands; "open" takes that signer's earlier mark back. (A host hiding
  // an item of their own event is 档案馆's to judge: it knows the events.)
  const authors = new Map(items.map((item) => [ref(item.by, item.key), item.by]));
  for (const mark of marks) {
    if (mark.body.to === "open") continue;
    const byAuthor = authors.get(mark.key) === mark.by;
    const byCoordinator = coordinators.has(mark.by) && mark.body.to !== "mine";
    if (byAuthor || byCoordinator) gone.add(mark.key);
  }
  return items.filter((item) => item.archived === true || (item.body.private !== true && !gone.has(ref(item.by, item.key))));
}

/** An http(s) address, or undefined: the only links a page will draw. */
export function safeUrl(text: string): string | undefined {
  try {
    const url = new URL(text.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}
