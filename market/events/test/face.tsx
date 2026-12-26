import { type Cell, cell } from "@pol/app-kit";
import { appWords } from "@pol/locale/words";
import { type AppEntry, shortName } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vitest";
import "../src/client/checkin.tsx";
import "../src/client/edit.tsx";
import "../src/client/forms.tsx";
import type { EventsActions, EventsDevice, EventsProps, NameOf } from "../src/client/kit.ts";
import "../src/client/manage/index.tsx";
import "../src/client/new.tsx";
import { EventsPage } from "../src/client/page.tsx";
import "../src/client/ticket.tsx";
import type { Ev, EvCity, EventsFormsSnap, EventsSnap } from "../src/model.ts";

export interface Setting {
  readonly me: string;
  readonly events: readonly Ev[];
  readonly forms?: EventsFormsSnap;
  readonly city?: EvCity | null;
  readonly pref?: Readonly<Record<string, string>>;
  readonly names?: Readonly<Record<string, string>>;
  readonly handles?: Readonly<Record<string, string>>;
  readonly known?: readonly string[];
  readonly now?: number;
  readonly actions?: Partial<EventsActions>;
  readonly device?: Partial<EventsDevice>;
  readonly useFile?: EventsProps["useFile"];
  readonly useCity?: EventsProps["useCity"];
  readonly renderSlot?: EventsProps["renderSlot"];
  readonly title?: string;
  readonly apps?: readonly string[];
}

export const DEFAULT_APPS: readonly string[] = ["live", "archive", "echo"];
const appOf = (name: string, title = name): AppEntry => ({ id: `pol/${name}`, name, title, publisher: "pol", enabled: true });

export interface Drawn {
  readonly box: HTMLElement;
  readonly asked: [string, ...unknown[]][];
  readonly went: string[];
  readonly said: string[];
  readonly snap: Cell<EventsSnap>;
  put(e: Ev): void;
  at(sub: string): Promise<void>;
  unmount(): void;
}

const NO_SEEN = { since: 0, ids: {} } as const;
const never = (): Promise<never> => new Promise<never>(() => {});

export const anchored =
  (fill: (name: string, owner: unknown) => ReactNode): EventsProps["renderSlot"] =>
  (name: string, owner: unknown) => (
    <div data-slot={name} style={{ display: "contents" }}>
      {fill(name, owner)}
    </div>
  );

const MEDIA = "img, svg, video, audio, canvas, iframe, input, select, textarea, button";
const drawnIn = (el: Element): boolean => !el.matches("[data-slot-error]") && (el.childNodes.length > 0 || el.matches(MEDIA));

export const takesNoRoom = (el: Element | null | undefined): boolean =>
  !!el && [...el.children].every((c) => c.matches("[data-slot]") && ![...c.children].some(drawnIn));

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
    ticket: async (eventId) => `os:ticket:${eventId}`,
    readTicket: wrote("readTicket", never),
    uploadCover: wrote("uploadCover", never),
    covers: async () => [],
    linkCard: wrote("linkCard", never),
    places: async () => [],
    importFrom: wrote("importFrom", never),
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
    saveQrImage: async () => {},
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
  const show = async (path: string) => {
    await act(async () => root.render(page(path)));
    if (box.querySelector(".ui-sec-skel")) {
      await vi.dynamicImportSettled();
      await act(async () => {});
    }
  };
  await show(sub);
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
    at: show,
    unmount: () => act(() => root.unmount()),
  };
}
