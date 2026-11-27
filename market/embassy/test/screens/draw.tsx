// 大使馆's page as its registration would draw it, for a view's test: the
// made-up city of data.ts given as sources, the standard kit with nothing
// behind it, and made-up actions that note what they were asked. What the
// page does on its side is made up too, but for V0.2's viewfinder, which is
// drawn as the plugin's apply draws it.

import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { lens } from "@pol/qr";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vitest";
import type { EmbassyFace, EmbassyProps } from "../../src/client/face.ts";
import { EmbassyPage } from "../../src/client/page.tsx";
import { embassyStore } from "../../src/client/store.ts";
import type { Embassy, EmbassyCity } from "../../src/model.ts";
import * as data from "./data.ts";

export interface Shape {
  readonly me?: string;
  readonly sub?: string;
  readonly city?: () => EmbassyCity;
  readonly settled?: boolean;
  readonly keys?: Embassy["keys"];
  readonly apps?: Embassy["apps"];
  readonly switches?: Embassy["switches"];
  /** The rows being switched now. */
  readonly switching?: ReadonlySet<string>;
  /** Actions and page-side parts in place of the made-up ones. */
  readonly over?: Partial<EmbassyProps>;
}

export interface Drawn {
  readonly box: HTMLElement;
  /** What the actions were asked, in order. */
  readonly asked: string[];
  /** Where the page moved to (go). */
  readonly went: string[];
  /** What the page said at its foot (toast), with whether it was bad news. */
  readonly said: (readonly [string, boolean])[];
  /** What the places were drawn with: their names and owner props. */
  readonly places: (readonly [string, object | undefined])[];
}

let mounted: Root | undefined;

/** Lets the page's work and the sheets' settle. */
export const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 10)));
};

/** Unmounts the page drawn last. */
export async function unmount(): Promise<void> {
  await act(async () => mounted?.unmount());
  mounted = undefined;
}

/** 大使馆's page over the made-up city, as `me`, at `sub`, with the clock at data.NOW. */
export async function draw({
  me = data.ADA,
  sub = "",
  city = data.city,
  settled = true,
  keys = data.KEYS,
  apps,
  switches,
  switching = new Set(),
  over = {},
}: Shape = {}): Promise<Drawn> {
  vi.useFakeTimers({ toFake: ["Date"], now: data.NOW });
  const c = city();
  const asked: string[] = [];
  const went: string[] = [];
  const said: (readonly [string, boolean])[] = [];
  const places: (readonly [string, object | undefined])[] = [];
  const note =
    (name: string) =>
    async (...args: unknown[]): Promise<void> =>
      void asked.push(
        [name, ...args.map((a) => (typeof a === "object" && a !== null && "id" in a ? (a as { id: string }).id : String(a)))].join(" "),
      );
  const no = async (): Promise<never> => {
    throw new Error("暂不支持此操作");
  };
  const side: Omit<EmbassyFace, "hooks"> = {
    invite: async () => {
      asked.push("invite");
      return { key: "inv-5", code: `inv-5.${"cd".repeat(32)}` };
    },
    codeOf: async (inv) => (inv.id === "inv-2" ? data.CODE : undefined),
    revoke: note("revoke"),
    admit: note("admit"),
    appoint: note("appoint"),
    vote: note("vote"),
    resign: note("resign"),
    edit: note("edit"),
    setAdmit: note("setAdmit"),
    logo: note("logo"),
    setOpen: note("setOpen"),
    setClosed: note("setClosed"),
    setKey: note("setKey"),
    probeKey: note("probeKey"),
    setAppKeys: async (platform, values) => void asked.push(`setAppKeys ${platform} ${JSON.stringify(values)}`),
    setService: note("setService"),
    decline: no,
    seat: no,
    object: no,
    rename: no,
    rekey: no,
    visa: no,
    shrink: async () => "",
    origin: () => location.origin,
    host: () => location.host,
    canShare: false,
    share: async () => {},
    copy: async () => true,
    download: () => {},
    lens: (box, onHit) => lens(box, onHit),
    openLink: () => false,
    keys: () => () => {},
  };
  const store = embassyStore().create();
  const props = {
    ...standardKit({
      // The city's card says when it closed (zumind 0184), as the device tells every page.
      useCity: hookOf({
        did: data.CITY,
        name: c.name,
        loaded: settled,
        resident: c.members.has(me),
        roles: [],
        ...(c.closed ? { closed: c.closed } : {}),
      }),
      useApps: hookOf([{ id: "e", name: "embassy", title: "大使馆", publisher: "pol", enabled: true }]),
      go: (to: string) => void went.push(to),
      toast: (text: string, bad = false) => void said.push([text, bad]),
    }),
    renderSlot: (name: string, owner?: object) => {
      places.push([name, owner]);
      return null;
    },
    sub,
    useEmbassy: hookOf(cell(data.embassy(me, c, keys, settled, undefined, apps, switches))),
    useNames: hookOf({ of: data.nameOf, handle: data.handleOf }),
    useProbing: hookOf(new Set<string>() as ReadonlySet<string>),
    useSwitching: hookOf(switching),
    useStore: hookOf(store),
    actions: store.actions,
    ...side,
    t: domain("embassy"),
    ...over,
  } as EmbassyProps;
  const box = document.createElement("div");
  document.body.append(box);
  mounted = createRoot(box);
  await act(async () => mounted?.render(<EmbassyPage {...props} />));
  await settle();
  return { box, asked, went, said, places };
}

/** Presses `node`, and lets what follows settle. */
export async function click(node: Element | null | undefined): Promise<void> {
  if (!node) throw new Error("nothing to press");
  await act(async () => (node as HTMLElement).click());
  await settle();
}

/** The first of `selector` under `box` whose text starts with `starts`. */
export const button = (box: ParentNode, selector: string, starts: string): Element | undefined =>
  [...box.querySelectorAll(selector)].find((b) => (b.textContent ?? "").startsWith(starts));

/** The sheet on top, once it is open. */
export async function sheet(): Promise<Element> {
  await vi.waitFor(() => {
    if (!document.querySelector(".ui-sheet")) throw new Error("no sheet");
  });
  await settle();
  const all = document.querySelectorAll(".ui-sheet");
  return all[all.length - 1] as Element;
}
