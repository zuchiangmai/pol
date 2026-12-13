import type { RecapEdition } from "@pol/app-kit";
import type { InternalRoute } from "@pol/contract/routes";

export type EventDraftMode = "promote" | "recap";

export function recapRouteOf(sub?: string): { job: string; edition?: RecapEdition["edition"] } | undefined {
  const parts = sub?.trim().split("/");
  if (parts?.[0] !== "recap" || !parts[1]?.trim() || parts.length > 3) return;
  const job = parts[1].trim();
  const edition = parts[2];
  if (edition === undefined) return { job };
  if (edition === "story" || edition === "manuscript") return { job, edition };
  return;
}

type PostRoute =
  | { readonly kind: "event"; readonly event: string; readonly mode: EventDraftMode; readonly refs: readonly string[] }
  | { readonly kind: "refs"; readonly event?: string; readonly refs: readonly string[] };

const MODES: ReadonlySet<string> = new Set<EventDraftMode>(["promote", "recap"]);

const listOf = (text: string): string[] =>
  text
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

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

export function eventDraftAddress(event: string, mode: EventDraftMode): InternalRoute {
  return `/post/from-event/${encodeURIComponent(`${event}||${mode}`)}`;
}
