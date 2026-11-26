// What the city's tests share: a model over a made-up device (state.ts with a
// CityEnv whose parts a test changes), the words the parts are given, and
// the props each part is drawn with, as dsh would hand them, from the
// model's sources.

import { cell } from "@pol/app-kit";
import type { SyncStatus } from "@pol/device";
import { domain } from "@pol/locale/words";
import type { Place } from "@pol/places";
import type { LinkNow } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { CitySheetProps } from "../src/client/sheet.tsx";
import type { CityBarProps, CityModel, CitySheetUi, CityWords, FoundCity } from "../src/model.ts";
import { type CityEnv, type CityState, type CityView, cityState } from "../src/state.ts";
import * as data from "./screens/data.ts";

export const WORDS: CityWords = {
  os: domain("os"),
  kernel: domain("kernel"),
  passport: domain("passport"),
  "pol-passport": domain("pol-passport"),
  kiln: domain("kiln"),
};
/** The shell's own words, as the locale binds them for the parts (pol-shell, then V0.2's shared ones). */
export const T = domain("pol-shell");

/** A made-up device the model reads: change a part and call `again`. */
export interface Device {
  status: SyncStatus;
  view: CityView | undefined;
  places: readonly Place[];
  name: string;
  waits: boolean;
  /** What the model was asked to do, in order. */
  readonly did: string[];
  search: (q: string) => Promise<readonly FoundCity[] | undefined>;
  add: (address: string) => Promise<boolean>;
  apply: (note?: string) => Promise<void>;
  admit?: "open" | "manual";
  canSignIn?: boolean;
}

/** A visitor here, everything in reach. */
export function device(over: Partial<Device> = {}): Device {
  return {
    status: data.UP,
    view: { me: data.ME, loaded: true, resident: false, roles: [] },
    places: data.PLACES,
    name: data.HERE.name,
    waits: false,
    did: [],
    search: async () => undefined,
    add: async () => false,
    apply: async () => undefined,
    ...over,
  };
}

export function modelOf(d: Device): CityState {
  const env: CityEnv = {
    did: data.HERE.did,
    status: () => d.status,
    view: () => d.view,
    places: () => d.places,
    name: () => d.name,
    waits: () => d.waits,
    show: (did) => void d.did.push(`show ${did}`),
    add: (address) => {
      d.did.push(`add ${address}`);
      return d.add(address);
    },
    search: (q) => {
      d.did.push(`search ${q}`);
      return d.search(q);
    },
    pick: (found) => void d.did.push(`pick ${found.origin}`),
    forget: (did) => void d.did.push(`forget ${did}`),
    ...(d.admit !== undefined ? { admit: () => d.admit } : {}),
    ...(d.canSignIn ? { signIn: () => void d.did.push("signIn") } : {}),
    apply: (note) => {
      d.did.push(note && note.trim() !== "" ? `apply ${note.trim()}` : "apply");
      return d.apply(note);
    },
    need: () => void d.did.push("need"),
  };
  return cityState(env);
}

/** What the factories and the sheet are handed besides the standard kit, from `model`. */
export function markProps(model: CityModel) {
  return {
    useMark: hookOf(model.sources.mark),
    useSwitchApps: hookOf([]),
    useSheet: hookOf(model.sources.sheet),
    words: WORDS,
    open: model.open,
    need: model.need,
    back: () => undefined,
    t: T,
  };
}

/** The standard kit with this city in it, at an address the page was opened at from outside; `link`, the way to its host. */
export function kit(link: LinkNow = "up", closed?: number) {
  return standardKit({
    useCity: hookOf({
      did: data.HERE.did,
      name: data.HERE.name,
      loaded: true,
      resident: false,
      roles: [],
      ...(closed === undefined ? {} : { closed }),
    }),
    useLink: hookOf(link),
  });
}

/** The sheet's props: its source, the model's actions, a store holding what is typed. */
export function sheetProps(model: CityModel, typed = cell<CitySheetUi>({ typed: "", joinNote: "" }), link: LinkNow = "up"): CitySheetProps {
  return {
    ...kit(link),
    useSheet: hookOf(model.sources.sheet),
    useStore: hookOf(typed),
    actions: {
      type: (text: string) => typed.set({ ...typed.getSnapshot(), typed: text }),
      note: (text: string) => typed.set({ ...typed.getSnapshot(), joinNote: text }),
    },
    words: WORDS,
    t: T,
    close: model.close,
    go: model.go,
    forget: model.forget,
    look: model.look,
    goTo: model.goTo,
    pick: model.pick,
    join: model.join,
    ...(model.signIn ? { signIn: model.signIn } : {}),
    need: model.need,
  } as unknown as CitySheetProps;
}

export type BarProps = CityBarProps;

/** Draws `node` in a box in the document's body; what it returns takes it off again. */
export async function draw(node: React.ReactNode): Promise<{ box: HTMLElement; off: () => void }> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(node));
  return {
    box,
    off: () => {
      act(() => root.unmount());
      box.remove();
    },
  };
}
