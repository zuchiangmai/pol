import { isAccountHost, isStandIn, recordCodeMap, recordSlug, resolveRecordSlug } from "@pol/app-kit";
import { sentence } from "@pol/locale/said";
import type { AppEntry, MainProps, RenderSlotOf, Source, SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import { useMemo, useState } from "react";
import type {
  ActionError,
  CapabilityId,
  Created,
  Ev,
  EvCity,
  EventsFormsSnap,
  EventsModel,
  EventsPlace,
  EventsSnap,
  Picture,
  PictureRef,
  Seen,
  SubmitEventFormOptions,
} from "../model.ts";
import { inCity, isHost, listed } from "./lib/ev.ts";
import type { SheetSpec } from "./sheets.tsx";

export { isAccountHost };

/** What an action's error says to the person: its source sentence, in their language, through the domains that know it. */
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

/** What a person is called: their name, the name written with them when none is known, or the end of their DID; with optional local `@handle` and known DIDs. */
export interface NameOf {
  (did: string, fallback?: string): string;
  readonly handle?: (did: string) => string | undefined;
  readonly known?: readonly string[];
}

/** A file to save, shown to copy instead where the page may not download (it is in a frame). */
export interface Dump {
  readonly name: string;
  readonly text: string;
}

/** What the page asks of the browser, answered in the interface plugin's apply (dsh's interface adapter). */
export interface EventsDevice {
  /** Whether the page is wide enough for the calendar's drawer (events.css's .ev-drawer). */
  wide(): boolean;
  /** The address to give others for a path of the city's site. */
  publicUrl(path: string): string;
  /** Copies `text`; false when the browser would not. */
  copyText(text: string): Promise<boolean>;
  /** Whether the device can hand a link to another app. */
  canShare(): boolean;
  /** Hands a link to another app; resolves however the person leaves it. */
  share(title: string, url: string): Promise<void>;
  /** Saves `text` as a file; the file's name and text when the page may not download it. */
  save(name: string, text: string, type: string): Dump | undefined;
  /** A picked picture made small, as bytes. */
  picture(file: File): Promise<Picture>;
  /** An address to show a picked file by, until it is let go. */
  preview(file: File): string;
  unpreview(url: string): void;
  /** The camera's viewfinder in `box`, reading QR codes; what it returns closes it. */
  lens(box: HTMLElement, onCode: (code: string) => void): () => void;
  /** Whether an address is this city's site (here, or the address it goes by). */
  ours(url: string): boolean;
  /** Opens an address of another site in a new tab. */
  openOutside(url: string): void;
  /** Leaves the drawer by going back, when the calendar is the page before it; false when it is not. */
  leavePeek(): boolean;
  /** Calls `fn` on Esc pressed on the page, not in a field nor over a sheet; what it returns stops that. */
  onEscape(fn: () => void): () => void;
  /** A value of the page's address after its `?` ("" when it has none). */
  query(name: string): string;
  /** The event as the model holds it now (an action that waited may hold an older copy). */
  latest(id: string): Ev | undefined;
}

/** The model's actions, each saying what it throws in the person's words; with the cover's file kept on the way. */
export interface EventsActions extends Omit<EventsModel, "sources" | "tile" | "create" | "copy" | "submitForm"> {
  create(fields: Parameters<EventsModel["create"]>[0], file?: File | null, capabilities?: readonly CapabilityId[]): Promise<Created>;
  copy(e: Ev, fields: Parameters<EventsModel["copy"]>[1], file?: File | null, capabilities?: readonly CapabilityId[]): Promise<Created>;
  submitForm(options: SubmitEventFormOptions): Promise<{ readonly id: string; readonly key: string }>;
}

/** What 活动's registration hands its page (index.ts). */
export interface EventsFace extends EventsActions, EventsDevice {
  readonly hooks: {
    readonly events: Source<EventsSnap>;
    readonly forms: Source<EventsFormsSnap>;
    /** Names of people, all at once: the page sorts and searches by them. */
    readonly names: Source<NameOf>;
    /** The time, once a minute: what is under way, today, over. */
    readonly clock: Source<number>;
  };
}

export type EventsProps = Omit<MainProps<EventsFace, "events">, "renderSlot"> &
  EventsStoreProps & { readonly renderSlot: RenderSlotOf<EventsPlace> };
export type T = EventsProps["t"];

/** What every part of the page is handed: the words, the snapshot's parts, the time, and the ways to act. */
export interface Kit {
  readonly t: T;
  readonly me: string;
  readonly city: EvCity | null;
  readonly world: ReadonlyMap<string, Ev>;
  readonly codes?: ReadonlyMap<string, string>;
  readonly forms: EventsFormsSnap;
  readonly gone: ReadonlySet<string>;
  readonly pref: Readonly<Record<string, string>>;
  readonly ui: EventsUiState;
  readonly uiActions: EventsUiActions;
  readonly reviewSeen: Seen;
  readonly joinSeen: Seen;
  readonly now: number;
  /** When the page's city closed (ms, zumind 0184); undefined while it is open. A closed city is only viewed. */
  readonly closed: number | undefined;
  readonly nameOf: NameOf;
  readonly useFile: EventsProps["useFile"];
  /** The apps on this device: which capabilities an event may switch on here. */
  readonly apps: readonly AppEntry[];
  /** Moves to an address of the page ("/events/…"). */
  readonly go: (address: string) => void;
  readonly toast: (text: string, bad?: boolean) => void;
  readonly renderSlot: RenderSlotOf<EventsPlace>;
  /** The actions and the browser's. */
  readonly a: EventsActions & EventsDevice;
  /** Opens one of the page's sheets (sheets.tsx). */
  readonly open: (sheet: SheetSpec) => void;
}

/** The city an event is in: the page's, when the event names one. */
export const cityOf = (k: Kit, e: Ev): EvCity | null => (e.polis ? k.city : null);
/** On this city's calendar, for this person: public, or for residents and they live here. */
export const ofCity = (e: Ev, c: EvCity): boolean => inCity(e, c) && (e.scope === "public" || (e.scope === "polis" && c.member));
/** Shown with no city: on a calendar, and public. */
export const shownAlone = (e: Ev): boolean => listed(e) && e.scope === "public";
/** The poster's picture: the cover file, else the picture of an event taken in; null for none. */
export const coverOf = (e: Ev): PictureRef | null =>
  e.cover !== "" && e.coverType !== "" ? { cid: e.cover, type: e.coverType } : e.src !== null && e.image !== "" ? { url: e.image } : null;
/** The `@handle` (`/@name`) known for `did` on this device, without a leading `@`. */
export const handleOf = (k: Pick<Kit, "nameOf">, did: string): string | undefined => k.nameOf.handle?.(did);
/** All real account DIDs known on this device (residents, visitors with handles/cards, and event participants) who may host. */
export function hostCandidates(k: Kit, extra: readonly string[] = []): string[] {
  const worldPeople = [...k.world.values()].flatMap((ev) => [ev.by, ...ev.hosts, ...ev.going.keys()]);
  return [...new Set([k.me, ...(k.city?.members ?? []), ...(k.nameOf.known ?? []), ...extra, ...worldPeople])].filter(
    (who) => isAccountHost(who) && !isStandIn(who),
  );
}
/** Residents of the page's city. */
export const residents = (k: Kit): string[] => [...(k.city?.members ?? [])];
/** Residents and visitors who may be made hosts of `e`. */
export const hostPicks = (k: Kit, e: Ev): string[] => hostCandidates(k, [...e.going.keys()]);
/** Residents not on the list yet, who may be put on it at the door. */
export const walkIns = (k: Kit, e: Ev): string[] => [...(k.city?.members ?? [])].filter((who) => !e.people.has(who) && !isHost(e, who));

/** Builds the suffix-free short-code table for `world`. */
export const evCodeMap = (world: ReadonlyMap<string, Ev>): ReadonlyMap<string, string> => recordCodeMap(world.keys());

/** Readable URL segment (`[title-slug-]shortCode`) for an event in `k.world`. */
export const evSlug = (k: Pick<Kit, "world" | "codes">, e: Pick<Ev, "id" | "title">): string =>
  recordSlug(e.id, e.title, k.codes ?? k.world.keys());

/** Resolves an event route segment (readable slug, raw `by~key`, or legacy 64-hex ID) against `k.world`. */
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
