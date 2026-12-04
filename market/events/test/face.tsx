import { type Cell, cell } from "@pol/app-kit";
import { appWords } from "@pol/locale/words";
import { type AppEntry, shortName } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { EventsActions, EventsDevice, EventsProps, NameOf } from "../src/client/kit.ts";
import { EventsPage } from "../src/client/page.tsx";
import type { Ev, EvCity, EventsFormsSnap, EventsSnap } from "../src/model.ts";

/** What a test sets about the person, the city and the device. */
export interface Setting {
  /** The person on this device; "" for nobody. */
  readonly me: string;
  readonly events: readonly Ev[];
  readonly forms?: EventsFormsSnap;
  readonly city?: EvCity | null;
  readonly pref?: Readonly<Record<string, string>>;
  /** What people are called; the others by the name written with them, or the end of their DID. */
  readonly names?: Readonly<Record<string, string>>;
  /** Optional `@handle` values known on this device. */
  readonly handles?: Readonly<Record<string, string>>;
  /** Optional known account DIDs (residents and visitors). */
  readonly known?: readonly string[];
  /** The page's time; the clock's now when not given. */
  readonly now?: number;
  readonly actions?: Partial<EventsActions>;
  readonly device?: Partial<EventsDevice>;
  readonly useFile?: EventsProps["useFile"];
  /** The city as the shell holds it (whether it has closed); an open city with no DID when not given. */
  readonly useCity?: EventsProps["useCity"];
  readonly renderSlot?: EventsProps["renderSlot"];
  readonly title?: string;
  /** The apps on this device besides 活动; those pol turns on by default when not given. */
  readonly apps?: readonly string[];
}

/** The apps pol turns on by default that bring an event capability. */
export const DEFAULT_APPS: readonly string[] = ["live", "archive", "echo"];
const appOf = (name: string, title = name): AppEntry => ({ id: `pol/${name}`, name, title, publisher: "pol", enabled: true });

/** The page as drawn, and what reached the model and the root from it. */
export interface Drawn {
  readonly box: HTMLElement;
  /** Each action as it reached the model: its name, then what it was given. */
  readonly asked: [string, ...unknown[]][];
  /** Where the page asked to go (go). */
  readonly went: string[];
  /** What the page said (toast), with `!` before a bad one. */
  readonly said: string[];
  readonly snap: Cell<EventsSnap>;
  /** The model read an event again: the page hears of it. */
  put(e: Ev): void;
  /** Draws the page at another address, the same face. */
  at(sub: string): Promise<void>;
  unmount(): void;
}

const NO_SEEN = { since: 0, ids: {} } as const;
const never = (): Promise<never> => new Promise<never>(() => {});

/**
 * Slots as dsh draws them: each one an anchor `div[data-slot]` with `display: contents`, there even when nothing fills it,
 * so a page cannot tell an empty slot by a null.
 */
export const anchored =
  (fill: (name: string, owner: unknown) => ReactNode): EventsProps["renderSlot"] =>
  (name: string, owner: unknown) => (
    <div data-slot={name} style={{ display: "contents" }}>
      {fill(name, owner)}
    </div>
  );

const MEDIA = "img, svg, video, audio, canvas, iframe, input, select, textarea, button";
const drawnIn = (el: Element): boolean => !el.matches("[data-slot-error]") && (el.childNodes.length > 0 || el.matches(MEDIA));

/**
 * Whether a box around other apps' places shows nothing, as events.css decides it in a browser: every child is a dsh anchor
 * holding no more than error marks and empty wrappers. happy-dom cannot evaluate that `:has` rule, so the tests ask this.
 */
export const takesNoRoom = (el: Element | null | undefined): boolean =>
  !!el && [...el.children].every((c) => c.matches("[data-slot]") && ![...c.children].some(drawnIn));

/** The snapshot the model would hand for these events. */
export function snapOf(s: Setting): EventsSnap {
  return {
    loaded: true,
    me: s.me,
    world: new Map(s.events.map((e) => [e.id, e])),
    gone: new Set(),
    city: s.city === undefined ? null : s.city,
    pref: { when: "up", view: "list", f: "all", ...s.pref },
    reviewSeen: NO_SEEN,
    joinSeen: NO_SEEN,
  };
}

/** Draws 活动 at `sub` with the setting given. */
export async function draw(sub: string, s: Setting): Promise<Drawn> {
  const box = document.createElement("div");
  document.body.append(box);
  const root: Root = createRoot(box);
  const snap = cell<EventsSnap>(snapOf(s));
  const formsSnap = cell<EventsFormsSnap>(s.forms ?? { loaded: true, defs: new Map(), entries: [] });
  const asked: [string, ...unknown[]][] = [];
  const went: string[] = [];
  const said: string[] = [];
  const nameOf: NameOf = Object.assign((did: string, fallback?: string) => s.names?.[did] ?? fallback ?? shortName(did), {
    ...(s.handles ? { handle: (did: string) => s.handles?.[did] } : {}),
    ...(s.known ? { known: s.known } : {}),
  });
  const wrote =
    <A extends unknown[], R>(name: string, then: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> => {
      asked.push([name, ...args.map((x) => (x !== null && typeof x === "object" && "id" in x ? (x as Ev).id : x))]);
      return then(...args);
    };
  const actions: EventsActions = {
    inRange: async () => [],
    setPref: wrote("setPref", async (key: string, value: string) => {
      const was = snap.getSnapshot();
      snap.set({ ...was, pref: { ...was.pref, [key]: value } });
    }),
    look: async () => {},
    create: wrote("create", never),
    copy: wrote("copy", never),
    edit: wrote("edit", never),
    state: wrote("state", never),
    setHosts: wrote("setHosts", never),
    pickSeason: wrote("pickSeason", never),
    hostNow: wrote("hostNow", async () => false),
    join: wrote("join", never),
    leave: wrote("leave", never),
    decide: wrote("decide", never),
    checkIn: wrote("checkIn", never),
    selfCheckIn: wrote("selfCheckIn", never),
    checkInMany: wrote("checkInMany", never),
    undoCheck: wrote("undoCheck", never),
    uncheck: wrote("uncheck", never),
    uncheckMany: wrote("uncheckMany", never),
    ticket: async (e) => `os:ticket:${e.id}`,
    readTicket: wrote("readTicket", never),
    uploadCover: wrote("uploadCover", never),
    covers: async () => [],
    linkCard: wrote("linkCard", never),
    places: async () => [],
    importFrom: wrote("importFrom", never),
    pushTo: wrote("pushTo", never),
    setCapability: wrote("setCapability", never),
    saveRules: wrote("saveRules", never),
    keepDraft: wrote("keepDraft", async () => {}),
    draft: async () => "",
    submitForm: wrote("submitForm", never),
  };
  for (const [name, fn] of Object.entries(s.actions ?? {})) {
    (actions as unknown as Record<string, unknown>)[name] = wrote(name, fn as (...args: unknown[]) => Promise<unknown>);
  }
  const device: EventsDevice = {
    wide: () => false,
    publicUrl: (path) => new URL(path, "http://localhost:3000/").href,
    copyText: async () => true,
    canShare: () => false,
    share: async () => {},
    save: () => undefined,
    picture: async (file) => ({ name: file.name, type: file.type, bytes: new Uint8Array() }),
    preview: () => "blob:picked",
    unpreview: () => {},
    lens: () => () => {},
    ours: (url) => url.startsWith("http://localhost:3000/"),
    openOutside: () => {},
    leavePeek: () => false,
    onEscape: () => () => {},
    query: () => "",
    latest: (id) => snap.getSnapshot().world.get(id),
    ...s.device,
  };
  const kit = standardKit({
    useApps: hookOf([appOf("events", s.title ?? "活动"), ...(s.apps ?? DEFAULT_APPS).map((name) => appOf(name))]),
    ...(s.useFile ? { useFile: s.useFile } : {}),
    ...(s.useCity ? { useCity: s.useCity } : {}),
    go: (to) => void went.push(to),
    toast: (text, bad) => void said.push(`${bad ? "!" : ""}${text}`),
  });
  const page = (at: string) => (
    <EventsPage
      {...kit}
      {...actions}
      {...device}
      sub={at}
      useEvents={hookOf(snap)}
      useForms={hookOf(formsSnap)}
      useNames={hookOf(nameOf)}
      useClock={hookOf(s.now ?? Date.now())}
      renderSlot={s.renderSlot ?? (() => null)}
      t={appWords("events")}
    />
  );
  await act(async () => root.render(page(sub)));
  return {
    box,
    asked,
    went,
    said,
    snap,
    put(e) {
      const was = snap.getSnapshot();
      act(() => snap.set({ ...was, world: new Map([...was.world, [e.id, e]]) }));
    },
    async at(next) {
      await act(async () => root.render(page(next)));
    },
    unmount: () => act(() => root.unmount()),
  };
}
