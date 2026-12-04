import { cell } from "@pol/app-kit";
import { appWords } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, createElement, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { SolaFace } from "../../src/client/face.ts";
import { reader } from "../../src/client/lib/remote.ts";
import { solaStore } from "../../src/client/store.ts";
import type { SolaBoard, SolaEvent, SolaFollow, SolaLayer, SolaPicks, SolaStatus } from "../../src/model.ts";
import * as data from "./data.ts";

/** Answers a fetch of Social Layer's public interface from the made-up data; anything else cannot be reached. */
export async function answered(url: string | URL | Request): Promise<Response> {
  const got = data.answer(String(url).replace("https://api.sola.day/api/v1", ""));
  return got === undefined
    ? new Response("{}", { status: 500 })
    : new Response(JSON.stringify(got), { status: 200, headers: { "content-type": "application/json" } });
}

export interface Shape {
  readonly me?: string;
  readonly bound?: boolean;
  readonly status?: SolaStatus | null;
  readonly picks?: Partial<SolaPicks>;
  readonly served?: boolean;
  readonly events?: Readonly<Record<string, Partial<SolaEvent>>>;
  readonly follows?: readonly SolaFollow[];
  readonly spaces?: readonly { readonly id: string; readonly name: string }[];
}

/** The layer the model would hand, over the made-up data. */
export function layerOf(shape: Shape = {}): SolaLayer {
  const me = shape.me ?? data.ME;
  const picks = new Map<string, SolaPicks>();
  if (shape.picks)
    for (const e of data.EVENTS) picks.set(e.id, { host: null, city: null, venue: null, kind: null, pending: false, ...shape.picks });
  return {
    city: { ...data.CITY },
    me,
    reviewer: (data.REVIEWERS as readonly string[]).includes(me),
    coordinator: me === data.ME,
    reviewers: new Set(data.REVIEWERS),
    residents: [...data.RESIDENTS],
    served: shape.served ?? true,
    events: new Map(data.EVENTS.map((e) => [e.id, { ...e, ...shape.events?.[e.id] }])),
    bind: shape.bound === false ? null : data.BIND,
    rule: data.RULE,
    picks,
    follows: shape.follows ?? data.FOLLOWS,
    skips: data.SKIPS,
    autos: data.AUTOS,
    accounts: data.ACCOUNTS,
    status: shape.status === undefined ? data.STATUS : shape.status,
    ...(shape.spaces ? { spaces: shape.spaces } : {}),
  };
}

/** The face the plugin would hand, over the made-up data; its actions note what they were asked in `asked`. */
export function faceOf(shape: Shape = {}, board: SolaBoard = { may: true, served: true, read: null }, asked: unknown[][] = []): SolaFace {
  const note =
    (name: string, answer: unknown = undefined) =>
    async (...args: unknown[]) => {
      asked.push([name, ...args]);
      return answer as never;
    };
  return {
    hooks: { layer: cell(layerOf(shape)), board: cell(board), now: cell(data.NOW), names: cell({ of: data.nameOf }) },
    save: note("save"),
    choose: note("choose"),
    setRule: note("setRule"),
    pick: note("pick", true),
    bindGroup: note("bindGroup"),
    unbindGroup: note("unbindGroup"),
    follow: note("follow"),
    unfollow: note("unfollow"),
    skip: note("skip"),
    take: note("take", true),
    follow2: note("follow2"),
    autoOn: note("autoOn"),
    autoOff: note("autoOff"),
    linkAccount: note("linkAccount"),
    unlinkAccount: note("unlinkAccount"),
    connectWallet: note("connectWallet", {
      account: { id: "9", name: "pol-7e5f4552", address: "0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf" },
    }),
    requestCode: note("requestCode"),
    login: note("login", { account: { id: "9", name: "city-account" } }),
    logout: note("logout"),
    retry: note("retry"),
    ...reader(),
    origin: globalThis.location?.origin ?? "",
    host: globalThis.location?.host ?? "",
    ours: (url) => {
      try {
        return new URL(url).origin === globalThis.location?.origin;
      } catch {
        return false;
      }
    },
    copy: note("copy", true),
  };
}

let roots: Root[] = [];
/** Takes away what was drawn. */
export async function unmount(): Promise<void> {
  for (const root of roots) await act(async () => root.unmount());
  roots = [];
}

/** Lets what a part does a little later (a read of Social Layer, a sheet opened) be done. */
export const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 25)));
};

/** Draws `C` with the standard kit, `face`'s hooks and actions and the owner's `props`, as its registration would. */
export async function draw(
  C: FunctionComponent<never>,
  face: SolaFace,
  props: Record<string, unknown>,
  toast: (text: string, bad?: boolean) => void = () => {},
): Promise<HTMLElement> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  const { hooks, ...rest } = face;
  const kit = standardKit({
    useCity: hookOf({ did: data.CITY.id, name: data.CITY.name, loaded: true, resident: true, roles: [] }),
    useApps: hookOf([{ id: "s", name: "sola", title: "Social Layer", publisher: "pol", enabled: true }]),
    useName: ((did: string, pick?: (v: string) => unknown) => (pick ? pick(data.nameOf(did)) : data.nameOf(did))) as ReturnType<
      typeof standardKit
    >["useName"],
    toast,
  });
  const store = solaStore().create();
  const given = {
    ...kit,
    ...rest,
    useLayer: hookOf(hooks.layer),
    useBoard: hookOf(hooks.board),
    useNow: hookOf(hooks.now),
    useNames: hookOf(hooks.names),
    useStore: hookOf(store),
    actions: store.actions,
    sub: "",
    t: appWords("sola"),
    ...props,
  };
  await act(async () => root.render(createElement(C as FunctionComponent<Record<string, unknown>>, given)));
  await settle();
  return box;
}
