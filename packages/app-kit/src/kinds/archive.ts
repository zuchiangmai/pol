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
  url: s.optional(s.string(2000)),
  text: s.optional(s.string(20_000)),
  event: s.optional(s.string(600)),
  tags: s.optional(s.array(s.string(40), 12)),
  about: s.optional(s.string(1000)),
  desc: s.optional(s.string(400)),
  site: s.optional(s.string(80)),
  pic: s.optional(
    s.object({ cid: s.string(200), type: s.string(80), size: s.int(), w: s.int(), h: s.int(), blob: s.optional(blobSchema) }),
  ),
  private: s.optional(s.boolean()),
  sharer: s.optional(s.object({ by: s.optional(s.string(600)), who: s.optional(s.string(40)), url: s.optional(s.string(500)) })),
  from: s.optional(s.array(s.string(600), 60)),
});
export type Material = Infer<typeof ItemBody>;

export const Materials = record("arc/item", ItemBody);
export const Hidden = record("arc/hide", s.object({}));

const FileRef = s.object({
  cid: s.string(200),
  type: s.string(120),
  size: s.int(),
  name: s.optional(s.string(120)),
  blob: s.optional(blobSchema),
});
const PicRef = s.object({ cid: s.string(200), type: s.string(80), size: s.int(), w: s.int(), h: s.int(), blob: s.optional(blobSchema) });

const FileBody = s.object({
  kind: s.oneOf("image", "file", "video", "audio"),
  title: s.text(120),
  about: s.optional(s.string(1000)),
  file: FileRef,
  w: s.optional(s.int()),
  h: s.optional(s.int()),
  dur: s.optional(s.int()),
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

/** An http(s) address, or undefined: the only links a page will draw. */
export function safeUrl(text: string): string | undefined {
  try {
    const url = new URL(text.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}
