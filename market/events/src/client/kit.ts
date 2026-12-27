import { isAccountHost, isStandIn, recordCodeMap, recordSlug, resolveRecordSlug } from "@pol/app-kit";
import { sentence } from "@pol/locale/said";
import type { AppEntry, MainProps, RenderSlotOf, Source, SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import { useMemo, useState } from "react";
import type { PublicPreview } from "../commands.ts";
import type {
  ActionError,
  ActionOutcome,
  BatchGuestsOutcome,
  CapabilityId,
  CoverChoice,
  Created,
  DecideInput,
  Ev,
  EvCity,
  EventSlotOwner,
  EventsFormsSnap,
  EventsPlace,
  EventsSnap,
  EvFields,
  GuestsInput,
  Picture,
  PictureRef,
  SaveRulesInput,
  Seen,
  SetCapabilityInput,
  SubmitEventFormOptions,
} from "../model.ts";
import { hasApp } from "./jit.ts";
import { inCity, isHost, listed } from "./lib/ev.ts";
import type { SheetSpec } from "./sheets.tsx";

export { isAccountHost };

export const errorText = (error: ActionError): string => sentence("events", error.messageKey, error.messageValues);

interface EventsUiState {
  calPast: boolean;
  calQuery: string;
  mineQuery: string;
  statusFor: string;
  statusKey: string;
  tag: string;
  moreTags: boolean;
}

interface EventsUiActions {
  readonly setCalPast: (past: boolean) => void;
  readonly setCalQuery: (query: string) => void;
  readonly setMineQuery: (query: string) => void;
  readonly setStatusFilter: (statusFor: string, statusKey: string) => void;
  readonly setTag: (tag: string) => void;
  readonly setMoreTags: (more: boolean) => void;
}

const DEFAULT_EVENTS_UI: EventsUiState = {
  calPast: false,
  calQuery: "",
  mineQuery: "",
  statusFor: "all",
  statusKey: "",
  tag: "",
  moreTags: false,
};

const fallbackEventsStore: SourceHook<EventsUiState> = (pick) => pick(DEFAULT_EVENTS_UI);

export const eventsUiStore = () =>
  defineStore({
    init: (): EventsUiState => ({ ...DEFAULT_EVENTS_UI }),
    actions: {
      setCalPast(state, past: boolean) {
        state.calPast = past;
      },
      setCalQuery(state, query: string) {
        state.calQuery = query;
      },
      setMineQuery(state, query: string) {
        state.mineQuery = query;
      },
      setStatusFilter(state, statusFor: string, statusKey: string) {
        state.statusFor = statusFor;
        state.statusKey = statusKey;
      },
      setTag(state, tag: string) {
        state.tag = tag;
      },
      setMoreTags(state, more: boolean) {
        state.moreTags = more;
      },
    },
  });

interface EventsStoreProps {
  readonly useStore?: SourceHook<EventsUiState>;
  readonly actions?: EventsUiActions;
}

export function useEventsUi(
  useStore?: SourceHook<EventsUiState>,
  actions?: EventsUiActions,
): { readonly ui: EventsUiState; readonly uiActions: EventsUiActions } {
  const [local, setLocal] = useState<EventsUiState>(DEFAULT_EVENTS_UI);
  const localActions = useMemo<EventsUiActions>(
    () => ({
      setCalPast: (calPast) => setLocal((s) => ({ ...s, calPast })),
      setCalQuery: (calQuery) => setLocal((s) => ({ ...s, calQuery })),
      setMineQuery: (mineQuery) => setLocal((s) => ({ ...s, mineQuery })),
      setStatusFilter: (statusFor, statusKey) => setLocal((s) => ({ ...s, statusFor, statusKey })),
      setTag: (tag) => setLocal((s) => ({ ...s, tag })),
      setMoreTags: (moreTags) => setLocal((s) => ({ ...s, moreTags })),
    }),
    [],
  );
  const stored = (useStore ?? fallbackEventsStore)((s) => s);
  if (useStore && actions) {
    return { ui: stored, uiActions: actions };
  }
  return { ui: local, uiActions: localActions };
}

export interface NameOf {
  (did: string, fallback?: string): string;
  readonly handle?: (did: string) => string | undefined;
  readonly known?: readonly string[];
}

export interface Dump {
  readonly name: string;
  readonly text: string;
}

export interface EventsDevice {
  wide(): boolean;
  publicUrl(path: string): string;
  copyText(text: string): Promise<boolean>;
  canShare(): boolean;
  share(title: string, url: string): Promise<void>;
  saveQrImage(url: string, name: string): Promise<void>;
  save(name: string, text: string, type: string): Dump | undefined;
  picture(file: File): Promise<Picture>;
  preview(file: File): string;
  unpreview(url: string): void;
  lens(box: HTMLElement, onCode: (code: string) => void): () => void;
  ours(url: string): boolean;
  openOutside(url: string): void;
  leavePeek(): boolean;
  onEscape(fn: () => void): () => void;
  query(name: string): string;
  latest(id: string): Ev | undefined;
}

export interface CheckHowUi {
  readonly ticketCode?: string;
  readonly ok?: boolean;
  readonly add?: boolean;
}

export interface EventsActions {
  setPref(key: string, value: string): Promise<void>;
  look(eventId: string): Promise<void>;
  previewEvent?(slug: string): Promise<PublicPreview>;
  create(fields: EvFields, file?: File | null, capabilities?: readonly CapabilityId[]): Promise<Created>;
  copy(eventId: string, fields: EvFields, file?: File | null, capabilities?: readonly CapabilityId[]): Promise<Created>;
  edit(eventId: string, patch: EvFields): Promise<void>;
  state(eventId: string, to: "upcoming" | "live" | "ended" | "cancelled" | "removed"): Promise<void>;
  setHosts(eventId: string, hosts: readonly string[]): Promise<void>;
  pickSeason(eventId: string, season: string): Promise<void>;
  hostNow(eventId: string): Promise<boolean>;
  join(eventId: string): Promise<void>;
  leave(eventId: string): Promise<void>;
  decide(input: DecideInput): Promise<BatchGuestsOutcome>;
  checkIn(eventId: string, who: string, how?: CheckHowUi): Promise<void>;
  selfCheckIn(eventId: string, code: string): Promise<void>;
  checkInMany(input: GuestsInput): Promise<BatchGuestsOutcome>;
  undoCheck(eventId: string, who: string): Promise<void>;
  uncheck(eventId: string, who: string): Promise<void>;
  uncheckMany(input: GuestsInput): Promise<BatchGuestsOutcome>;
  ticket(eventId: string): Promise<string>;
  readTicket(
    eventId: string,
    code: string,
  ): Promise<{ readonly valid: boolean; readonly who: string; readonly why: string; readonly code: string }>;
  uploadCover(eventId: string | null, picture: Picture): Promise<string>;
  covers(eventId: string): Promise<readonly CoverChoice[]>;
  linkCard(url: string): Promise<{ readonly title: string; readonly image: string; readonly site: string }>;
  places(q: string, lang: string): Promise<readonly { readonly label: string; readonly place: string }[]>;
  importFrom(source: "sola" | "luma", url: string): Promise<readonly string[]>;
  setCapability(input: SetCapabilityInput): Promise<ActionOutcome>;
  saveRules(input: SaveRulesInput): Promise<ActionOutcome>;
  keepDraft(key: string, text: string): Promise<void>;
  draft(key: string): Promise<string>;
  submitForm(options: SubmitEventFormOptions): Promise<{ readonly id: string; readonly key: string }>;
}

export interface EventsFace extends EventsActions, EventsDevice {
  readonly hooks: {
    readonly events: Source<EventsSnap>;
    readonly forms: Source<EventsFormsSnap>;
    readonly names: Source<NameOf>;
    readonly clock: Source<number>;
  };
}

export type EventsProps = Omit<MainProps<EventsFace, "events">, "renderSlot"> &
  EventsStoreProps & { readonly renderSlot: RenderSlotOf<EventsPlace> };
export type T = EventsProps["t"];

export interface Kit {
  readonly t: T;
  readonly me: string;
  readonly city: EvCity | null;
  readonly world: ReadonlyMap<string, Ev>;
  readonly codes?: ReadonlyMap<string, string>;
  readonly forms: EventsFormsSnap;
  readonly gone: ReadonlySet<string>;
  readonly syncing?: boolean;
  readonly routeCity?: string;
  readonly pref: Readonly<Record<string, string>>;
  readonly ui: EventsUiState;
  readonly uiActions: EventsUiActions;
  readonly reviewSeen: Seen;
  readonly joinSeen: Seen;
  readonly now: number;
  readonly closed: number | undefined;
  readonly nameOf: NameOf;
  readonly useFile: EventsProps["useFile"];
  readonly apps: readonly AppEntry[];
  readonly go: (address: string) => void;
  readonly toast: (text: string, bad?: boolean) => void;
  readonly renderSlot: RenderSlotOf<EventsPlace>;
  readonly a: EventsActions & EventsDevice;
  readonly open: (sheet: SheetSpec) => void;
}

export const cityOf = (k: Kit, e: Ev): EvCity | null => (e.polis ? k.city : null);
export const ofCity = (e: Ev, c: EvCity): boolean => inCity(e, c) && (e.scope === "public" || (e.scope === "polis" && c.member));
export const shownAlone = (e: Ev): boolean => listed(e) && e.scope === "public";
export const acceptsGuestUploads = (k: Kit, e: Ev): boolean =>
  k.closed === undefined &&
  e.polis === k.city?.id &&
  e.scope === "public" &&
  e.review === "ok" &&
  e.kind !== "season" &&
  e.state !== "cancelled" &&
  !e.removed &&
  !e.archived &&
  !e.pending &&
  hasApp(k.apps, "archive");
export function materialOwner(owner: EventSlotOwner, materials?: "available" | "upload"): EventSlotOwner {
  if (!materials) return owner;
  return { ...owner, guestUpload: true, ...(materials === "upload" ? { upload: true } : {}) };
}
export const coverOf = (e: Partial<Pick<Ev, "cover" | "coverType" | "src" | "image">>): PictureRef | null =>
  e.cover && e.coverType ? { cid: e.cover, type: e.coverType } : e.src !== null && e.image ? { url: e.image } : null;
export const handleOf = (k: Pick<Kit, "nameOf">, did: string): string | undefined => k.nameOf.handle?.(did);
export function hostCandidates(k: Kit, extra: readonly string[] = []): string[] {
  const cityId = k.city?.id;
  const worldPeople = [...k.world.values()].flatMap((ev) => [ev.by, ...ev.hosts, ...ev.going.keys()]);
  return [...new Set([k.me, ...(k.city?.members ?? []), ...(k.nameOf.known ?? []), ...extra, ...worldPeople])].filter(
    (who) => who !== cityId && isAccountHost(who) && !isStandIn(who),
  );
}
export const residents = (k: Kit): string[] => [...(k.city?.members ?? [])];
export const hostPicks = (k: Kit, e: Ev): string[] => hostCandidates(k, [...e.going.keys()]);
export const walkIns = (k: Kit, e: Ev): string[] => [...(k.city?.members ?? [])].filter((who) => !e.people.has(who) && !isHost(e, who));

export const evCodeMap = (world: ReadonlyMap<string, Ev>): ReadonlyMap<string, string> => recordCodeMap(world.keys());

export const evSlug = (k: Pick<Kit, "world" | "codes">, e: Pick<Ev, "id" | "title">): string =>
  recordSlug(e.id, e.title, k.codes ?? k.world.keys());

export function resolveEv(k: Pick<Kit, "world" | "codes">, param: string): Ev | undefined {
  if (!param) return undefined;
  const direct = k.world.get(param);
  if (direct) return direct;
  return resolveRecordSlug(
    param,
    k.world.values(),
    (e) => e.id,
    (e) => e.title,
    k.codes,
  );
}
