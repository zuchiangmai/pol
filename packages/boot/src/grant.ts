import { Context } from "cordis";

/** The caller's grant for one service, nearest row first; undefined when none. */
export function grantOf(caller: Context, service: string): unknown {
  let layer: unknown = caller[Context.intercept];
  while (layer !== null && typeof layer === "object" && service in layer) {
    if (Object.hasOwn(layer, service)) return (layer as Record<string, unknown>)[service];
    layer = Object.getPrototypeOf(layer);
  }
  return undefined;
}

/** A list of strings under `key` in a grant; empty when the grant has none or is malformed. */
export function grantedList(grant: unknown, key: string): readonly string[] {
  if (grant === null || typeof grant !== "object") return [];
  const list: unknown = (grant as Record<string, unknown>)[key];
  return Array.isArray(list) && list.every((item) => typeof item === "string") ? list : [];
}

/** Named UI slots granted to `caller` under `intercept.slots` (list or `{ fill }`). */
export function grantedSlots(caller: Context): readonly string[] {
  const raw = grantOf(caller, "slots");
  if (Array.isArray(raw) && raw.every((item) => typeof item === "string")) return raw;
  return grantedList(raw, "fill");
}
