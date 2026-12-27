import type { ActionOutcome, Infer, venueOptionsArgs, venueOptionsResult } from "@pol/app-kit";
import { type CardFeedback, type CardPhase, sanitizeFeedback } from "@pol/app-kit";
import type { RunPluginActionInput, RunPluginActionResult } from "./commands.ts";
import type { DemosSnapshot } from "./model.ts";

export interface CardSnapshot
  extends Pick<DemosSnapshot, "city" | "me" | "canManageCity" | "canUseAssistant" | "plugins" | "disabledPlugins"> {
  readonly activeBot: Pick<DemosSnapshot["activeBot"], "id" | "scope" | "plugins" | "restored">;
  readonly active?: Pick<NonNullable<DemosSnapshot["active"]>, "job" | "owner" | "bot" | "scope" | "deliverables">;
}
interface CardScope {
  readonly city: string;
  readonly owner: string;
  readonly bot: string;
  readonly job: string;
}
type FeedbackInput = Omit<CardFeedback, "values" | "result"> & { readonly args?: unknown; readonly result?: unknown };
interface CardInteraction {
  readonly job: string;
  readonly surface: string;
  readonly action?: string;
  readonly phase: Extract<CardPhase, "selected" | "edited" | "cancelled" | "resumed" | "confirmed" | "failed">;
  readonly choice?: string;
  readonly args?: Readonly<Record<string, unknown>>;
}
export type VenueQuery = Infer<typeof venueOptionsArgs>;
export type VenueList = Infer<typeof venueOptionsResult>["items"];
export interface PlaceSource {
  job: string;
  app: string;
  command: string;
  field: string;
}
export interface SignupPreview {
  state: "open" | "pending" | "going" | "cancelled" | "ended" | "full";
  approval: boolean;
  scope?: "public" | "polis" | "link";
  remaining?: number;
}
export interface CardForm {
  name: string;
  detail: string;
  id?: string;
  start?: number;
  end?: number;
  definition?: unknown;
  signup?: SignupPreview;
  eventSettings?: Readonly<Record<string, boolean | string | number>>;
  eventSlug?: string;
  tz?: string;
  allDay?: boolean;
}
export interface CardBridge {
  venues?(source: PlaceSource, input: VenueQuery): Promise<VenueList>;
  addresses?(source: PlaceSource, query: string, lang: string): Promise<readonly { label: string; place: string }[]>;
  readFile?(
    job: string,
    app: string,
    cid: string,
    type?: string,
  ): Promise<{ readonly bytes: Uint8Array; readonly type: string } | undefined>;
  change(item: CardInteraction): void;
  telegram(bot: string): (command: string, phase: CardPhase) => void;
  upload(
    input: RunPluginActionInput,
    file: { bytes: Uint8Array; type: string; name: string },
  ): Promise<ActionOutcome<RunPluginActionResult>>;
  form(job: string, app: string, command: string, id: string): Promise<CardForm | undefined>;
}

export function currentCardScope(snapshot: CardSnapshot): CardScope | undefined {
  const { me, city, active, activeBot } = snapshot;
  if (!me || !city || activeBot.scope !== "self" || !(snapshot.canUseAssistant || snapshot.canManageCity)) return;
  if (active && (active.scope !== "self" || active.owner !== me || active.bot !== activeBot.id)) return;
  return { owner: me, city, bot: activeBot.id, job: active?.job ?? "" };
}

function scopeKey(s: CardScope) {
  return JSON.stringify([s.city, s.owner, s.bot, s.job]);
}
interface Bucket {
  readonly key: string;
  readonly entries: CardFeedback[];
}
export function interactionQueue() {
  const buffers = new Map<string, Bucket>();
  const listeners = new Map<string, Set<(e: CardFeedback) => void>>();
  function push(scope: CardScope, input: FeedbackInput) {
    const entry = sanitizeFeedback({ ...input, values: input.args });
    if (!entry) return;
    const key = scopeKey(scope);
    const bucket = buffers.get(key) ?? { key, entries: [] };
    const prev = bucket.entries.at(-1);
    if (
      prev &&
      prev.app === entry.app &&
      prev.command === entry.command &&
      prev.phase === entry.phase &&
      prev.action === entry.action &&
      prev.surface === entry.surface
    ) {
      if (JSON.stringify(prev) === JSON.stringify(entry)) return;
      if (entry.phase === "edited" || entry.phase === "selected") bucket.entries.pop();
    }
    bucket.entries.push(entry);
    if (bucket.entries.length > 12) bucket.entries.shift();
    buffers.set(key, bucket);
    if (buffers.size > 24) buffers.delete(buffers.keys().next().value ?? "");
    for (const emit of listeners.get(key) ?? []) emit(entry);
  }
  function peek(scope: CardScope, apps: readonly string[]) {
    const bucket = buffers.get(scopeKey(scope));
    const eligible = (bucket?.entries ?? []).filter((e) => e.app === "telegram" || e.app === "report" || apps.includes(e.app));
    const entries = eligible.slice();
    while (entries.length && new TextEncoder().encode(JSON.stringify(entries)).byteLength > 4096) entries.shift();
    return {
      entries,
      ack: () => {
        if (!bucket) return;
        for (const sent of eligible) {
          const i = bucket.entries.indexOf(sent);
          if (i !== -1) bucket.entries.splice(i, 1);
        }
      },
    };
  }
  function listen(scope: CardScope, emit: (e: CardFeedback) => void) {
    const key = scopeKey(scope);
    const set = listeners.get(key) ?? new Set();
    set.add(emit);
    listeners.set(key, set);
    return () => {
      set.delete(emit);
      if (set.size === 0 && listeners.get(key) === set) listeners.delete(key);
    };
  }
  return {
    push,
    peek,
    listen,
    clear: () => {
      buffers.clear();
      listeners.clear();
    },
  };
}
