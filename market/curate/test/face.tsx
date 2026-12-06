import { type Cell, cell } from "@pol/app-kit";
import { appWords } from "@pol/locale/words";
import { shortName } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CurateBanner, CurateDuty, TodayRow } from "../src/client/fills.tsx";
import type { BannerProps, CurateActions, CurateDevice, CurateProps, DutyProps, FillProps, NameOf } from "../src/client/kit.ts";
import { CuratePage } from "../src/client/page.tsx";
import { curateStore } from "../src/client/store.ts";
import type { CurateCity, CurateEvent, CurateFormsSnap, CurateLog, CurateOffice, CurateSnap } from "../src/model.ts";

export interface Setting {
  readonly me: string;
  readonly events: readonly CurateEvent[];
  readonly forms?: CurateFormsSnap;
  readonly city?: CurateCity | null;
  readonly office?: CurateOffice;
  readonly log?: readonly CurateLog[];
  readonly loaded?: boolean;
  readonly online?: boolean;
  readonly names?: Readonly<Record<string, string>>;
  readonly handles?: Readonly<Record<string, string>>;
  readonly known?: readonly string[];
  readonly now?: number;
  readonly actions?: Partial<CurateActions>;
  readonly device?: Partial<CurateDevice>;
  readonly useFile?: CurateProps["useFile"];
  readonly useCity?: CurateProps["useCity"];
  readonly title?: string;
}

export interface Drawn {
  readonly box: HTMLElement;
  readonly asked: [string, ...unknown[]][];
  readonly went: string[];
  readonly said: string[];
  readonly snap: Cell<CurateSnap>;
  at(sub: string): Promise<void>;
  unmount(): void;
}

const never = (): Promise<never> => new Promise<never>(() => {});

export function snapOf(s: Setting): CurateSnap {
  return {
    loaded: s.loaded ?? true,
    me: s.me,
    city: s.city === undefined ? null : s.city,
    office: s.office ?? "",
    world: new Map(s.events.map((e) => [e.id, e])),
    log: s.log ?? [],
    online: s.online ?? true,
  };
}

export const renderSlot = ((name: string, owner?: object): ReactNode =>
  createElement("i", { className: "slot", "data-slot": name }, JSON.stringify(owner))) as CurateProps["renderSlot"];

const written = (x: unknown): unknown =>
  Array.isArray(x) ? x.map(written) : x !== null && typeof x === "object" && "title" in x && "id" in x ? (x as CurateEvent).title : x;

function parts(s: Setting) {
  const snap = cell<CurateSnap>(snapOf(s));
  const formsSnap = cell<CurateFormsSnap>(s.forms ?? { loaded: true, online: true, defs: new Map(), feedback: [], applications: [] });
  const asked: [string, ...unknown[]][] = [];
  const went: string[] = [];
  const said: string[] = [];
  const nameOf: NameOf = Object.assign((did: string) => s.names?.[did] ?? shortName(did), {
    ...(s.handles ? { handle: (did: string) => s.handles?.[did] } : {}),
    ...(s.known ? { known: s.known } : {}),
  });
  const wrote =
    <A extends unknown[], R>(name: string, then: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> => {
      asked.push([name, ...args.map(written)]);
      return then(...args);
    };
  const actions: CurateActions = {
    pass: wrote("pass", never),
    decline: wrote("decline", never),
    bin: wrote("bin", never),
    setHosts: wrote("setHosts", never),
    addPlace: wrote("addPlace", never),
    removePlace: wrote("removePlace", never),
    setAllowVisitors: wrote("setAllowVisitors", never),
    reviewEvent: wrote("reviewEvent", never),
    reviewApplication: wrote("reviewApplication", never),
    setFormOpen: wrote("setFormOpen", never),
  };
  for (const [name, fn] of Object.entries(s.actions ?? {})) {
    (actions as unknown as Record<string, unknown>)[name] = wrote(name, fn as (...args: unknown[]) => Promise<unknown>);
  }
  const device: CurateDevice = {
    publicUrl: (path) => new URL(path, "http://localhost:3000/").href,
    copyText: async () => true,
    saveQrImage: async () => true,
    ...s.device,
  };
  const kit = standardKit({
    useApps: hookOf([{ id: "pol/curate", name: "curate", title: s.title ?? "策展", publisher: "pol", enabled: true }]),
    ...(s.useCity ? { useCity: s.useCity } : {}),
    ...(s.useFile ? { useFile: s.useFile } : {}),
    go: (to) => void went.push(to),
    toast: (text, bad) => void said.push(`${bad ? "!" : ""}${text}`),
  });
  return { snap, formsSnap, asked, went, said, nameOf, actions, device, kit };
}

async function mount(node: (sub: string) => ReactNode, sub: string, p: ReturnType<typeof parts>): Promise<Drawn> {
  const box = document.createElement("div");
  document.body.append(box);
  const root: Root = createRoot(box);
  await act(async () => root.render(node(sub)));
  return {
    box,
    asked: p.asked,
    went: p.went,
    said: p.said,
    snap: p.snap,
    async at(next) {
      await act(async () => root.render(node(next)));
    },
    unmount: () => act(() => root.unmount()),
  };
}

export async function draw(sub: string, s: Setting): Promise<Drawn> {
  const p = parts(s);
  const store = curateStore().create();
  const page = (at: string) => (
    <CuratePage
      {...p.kit}
      {...p.actions}
      {...p.device}
      sub={at}
      useCurate={hookOf(p.snap)}
      useForms={hookOf(p.formsSnap)}
      useNames={hookOf(p.nameOf)}
      useClock={hookOf(s.now ?? Date.now())}
      useStore={hookOf(store)}
      actions={store.actions}
      renderSlot={renderSlot}
      t={appWords("curate")}
    />
  );
  return mount(page, sub, p);
}

export interface BannerOwner {
  readonly surface?: "public" | "drawer";
  readonly phase?: "before" | "day" | "after" | "cancelled";
  readonly from?: `/${string}`;
}

export async function fill(which: "banner" | "duty" | "today", sub: string, s: Setting, owner: BannerOwner = {}): Promise<Drawn> {
  const p = parts(s);
  const props = (at: string) => ({
    ...p.kit,
    sub: at,
    useCurate: hookOf(p.snap),
    useClock: hookOf(s.now ?? Date.now()),
    reviewEvent: p.actions.reviewEvent,
    t: appWords("curate"),
  });
  const node = (at: string) => {
    if (which === "banner") {
      const bar: BannerProps = {
        ...props(at),
        event: { city: s.city?.id ?? "", event: at },
        role: "curator",
        surface: owner.surface ?? "public",
        phase: owner.phase ?? "before",
        from: owner.from ?? `/events/${at}`,
      };
      return <CurateBanner {...bar} />;
    }
    if (which === "duty") {
      const row: DutyProps = { ...props(at), city: at, role: "curator" };
      return <CurateDuty {...row} />;
    }
    return <TodayRow {...(props(at) as unknown as FillProps)} />;
  };
  return mount(node, sub, p);
}
