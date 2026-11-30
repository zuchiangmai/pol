import type { InternalRoute } from "@pol/contract/routes";

/** Which draft an event asks 发布 for: a warm-up before it, or a recap thread after it. */
export type EventDraftMode = "promote" | "recap";

/** What a `/post/<sub>` address asks for: a draft for an event, or a draft from archive refs. */
export type PostRoute =
  | { readonly kind: "event"; readonly event: string; readonly mode: EventDraftMode; readonly refs: readonly string[] }
  | { readonly kind: "refs"; readonly event?: string; readonly refs: readonly string[] };

const MODES: ReadonlySet<string> = new Set<EventDraftMode>(["promote", "recap"]);

const listOf = (text: string): string[] =>
  text
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

/**
 * Reads `from-event/<event>|<refs,…>|<promote|recap>`, the older `from-event/<event>|<refs,…>` and
 * `from-event/<refs,…>`, and `from/<refs,…>`; undefined for anything else.
 */
export function postRouteOf(sub: string): PostRoute | undefined {
  const raw = sub.trim();
  if (raw.startsWith("from/")) {
    const refs = listOf(raw.slice("from/".length));
    return refs.length > 0 ? { kind: "refs", refs } : undefined;
  }
  if (!raw.startsWith("from-event/")) return undefined;
  const parts = raw.slice("from-event/".length).split("|");
  if (parts.length === 3) {
    const [event = "", refs = "", mode = ""] = parts.map((p) => p.trim());
    if (event === "" || !MODES.has(mode)) return undefined;
    return { kind: "event", event, mode: mode === "recap" ? "recap" : "promote", refs: listOf(refs) };
  }
  if (parts.length === 2) {
    const event = parts[0]?.trim() ?? "";
    const refs = listOf(parts[1] ?? "");
    if (event === "" && refs.length === 0) return undefined;
    return event === "" ? { kind: "refs", refs } : { kind: "refs", event, refs };
  }
  if (parts.length === 1) {
    const refs = listOf(parts[0] ?? "");
    return refs.length > 0 ? { kind: "refs", refs } : undefined;
  }
  return undefined;
}

/** The address that opens 发布 on a draft for `event`; the whole tail is one path part. */
export function eventDraftAddress(event: string, mode: EventDraftMode): InternalRoute {
  return `/post/from-event/${encodeURIComponent(`${event}||${mode}`)}`;
}
