// The record types of the city's archive, shared by the apps that add to it
// or read it (档案馆, 广场, 录制, 现场, 回声…).
//
//   arc/item   by who added it, to the city; key: the item's own key
//   arc/hide   by a curator or coordinator, to the city; key: the item's ref
//
// An item is a link or a note for now; files and pictures come with the
// city's file service (see the order of capabilities in ARCHITECTURE.md).

import type { CityView } from "@pol/device";
import type { AppServices } from "../context.ts";
import { type Item, record } from "../record.ts";
import { type Infer, s } from "../schema.ts";
import { ref } from "./events.ts";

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
});
export type Material = Infer<typeof ItemBody>;

export const Materials = record("arc/item", ItemBody);
export const Hidden = record("arc/hide", s.object({}));

/** The archive as people see it: everything added, less what someone in office hid. Newest first. */
export async function readArchive(store: AppServices["store"], city: CityView): Promise<Item<Material>[]> {
  const [items, hidden] = await Promise.all([Materials.list(store, { to: city.did }), Hidden.list(store, { to: city.did })]);
  const inOffice = new Set([...city.holders.curator, ...city.holders.coordinator]);
  const gone = new Set(hidden.filter((h) => inOffice.has(h.by)).map((h) => h.key));
  return items.filter((item) => !gone.has(ref(item.by, item.key)));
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
