// Draws 档案馆's page as its registration would, over the made-up archive of
// archive.ts: the standard kit (its factories drawing what the page gives as
// their fallback, as with no ui-city), the plugin's face with made-up actions
// that say what they were asked, `t` for 档案馆's words. For the screens and
// the page's tests; they pin the words to the source (zh-Hans) and TZ to UTC.

import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ArchiveProps } from "../../src/client/face.ts";
import { Materials, type MaterialsProps } from "../../src/client/materials.tsx";
import { ArchivePage } from "../../src/client/page.tsx";
import type { ArchivePref } from "../../src/model.ts";
import { archiveOf, type Shape } from "./archive.ts";
import * as data from "./data.ts";

let root: Root | undefined;
/** The props the page was drawn with last, for drawing it again at another address. */
let drawn: ArchiveProps | undefined;
/** Takes away what was drawn last. */
export async function unmount(): Promise<void> {
  await act(async () => root?.unmount());
  root = undefined;
  drawn = undefined;
}

/** What the plugin hands the page beside the standard kit, `sub` and `t`: its sources as hooks, and its actions. */
type Face = Omit<ArchiveProps, keyof ReturnType<typeof standardKit> | "sub" | "t">;

/** What the plugin hands the page, over the made-up archive; the actions are made-up, and say what they were asked. */
export function faceOf(shape: Shape & { readonly pref?: ArchivePref }, asked: unknown[][] = []): Face {
  const note =
    <R,>(name: string, answer: R) =>
    async (...args: unknown[]): Promise<R> => {
      asked.push([name, ...args]);
      return answer;
    };
  const said =
    (name: string) =>
    (...args: unknown[]) =>
      void asked.push([name, ...args]);
  let typed = "";
  const unsaid = new Map<string, string>();
  return {
    useArchive: hookOf(cell(archiveOf(shape))),
    usePref: hookOf(cell(shape.pref ?? {})),
    useNames: hookOf(cell({ of: data.nameOf })),
    setPref: note("setPref", undefined),
    newChannel: note("newChannel", data.TOPIC),
    connect: note("connect", undefined),
    edit: note("edit", undefined),
    setStatus: note("setStatus", undefined),
    comment: note("comment", undefined),
    mark: note("mark", undefined),
    design: note("design", {}),
    fillCard: note("fillCard", undefined),
    add: note("add", "9".repeat(64)),
    addText: note("addText", "9".repeat(64)),
    addCanvas: note("addCanvas", "9".repeat(64)),
    card: note("card", null),
    openDeck: async () => {
      throw new Error("无法预览此文件");
    },
    firstPage: async () => "",
    tidy: async () => null,
    fileUrl: async (cid: string) => ({ url: `blob:${cid}`, release: () => {} }),
    missing: async () => false,
    preview: () => "",
    unpreview: () => {},
    savePng: () => {},
    keys: () => () => {},
    drops: () => () => {},
    came: () => undefined,
    back: () => {},
    replace: said("replace"),
    at: () => 0,
    typed: {
      get: () => typed,
      set: (v: string) => {
        typed = v;
      },
    },
    unsaid: {
      get: (id: string) => unsaid.get(id) ?? "",
      set: (id: string, text: string) => void unsaid.set(id, text),
    },
  };
}

/** A component factory as it is drawn with its row away: what the page gives as its fallback. */
const fallbackOf: ArchiveProps["renderFactorySlot"] = (_name, _props, options) => options?.fallback ?? null;

export const kit = () =>
  standardKit({
    useApps: hookOf([{ id: "a", name: "archive", title: "档案馆", publisher: "pol", enabled: true }]),
    useFile: (cid: string) => (cid ? `blob:${cid}` : undefined),
    useName: ((did: string) => data.nameOf(did)) as ReturnType<typeof standardKit>["useName"],
    renderFactorySlot: fallbackOf,
  });

/** Lets what the page does a little later be done. */
export const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 25)));
};

export async function page(
  sub: string,
  shape: Shape & { readonly pref?: ArchivePref } = {},
  then?: (box: HTMLElement) => void | Promise<void>,
  asked?: unknown[][],
  over: Partial<ArchiveProps> = {},
): Promise<HTMLElement> {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  const props: ArchiveProps = Object.assign({ ...kit(), ...faceOf(shape, asked), sub, t: domain("archive") }, over);
  drawn = props;
  await act(async () => root?.render(createElement(ArchivePage, props)));
  await settle();
  if (then) {
    await act(async () => then(box));
    await settle();
  }
  return box;
}

/** Draws the page drawn last again at another address, as the shell does when the address changes: nothing is mounted afresh but what the page itself draws anew. */
export async function moveTo(sub: string): Promise<void> {
  if (!drawn) throw new Error("nothing drawn to move");
  const props: ArchiveProps = { ...drawn, sub };
  drawn = props;
  await act(async () => root?.render(createElement(ArchivePage, props)));
  await settle();
}

export async function materials(
  sub: string,
  shape: Shape & { readonly pref?: ArchivePref; readonly variant?: "public" | "manage" } = {},
  then?: (box: HTMLElement) => void | Promise<void>,
  asked?: unknown[][],
  over: Partial<MaterialsProps> = {},
): Promise<HTMLElement> {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  const props: MaterialsProps = {
    ...kit(),
    ...faceOf(shape, asked),
    sub,
    ...(shape.variant ? { variant: shape.variant } : {}),
    t: domain("archive"),
    ...over,
  };
  await act(async () => root?.render(createElement(Materials, props)));
  await settle();
  if (then) {
    await act(async () => then(box));
    await settle();
  }
  return box;
}

export const click = (box: ParentNode, selector: string): void => (box.querySelector(selector) as HTMLElement).click();

/** Opens a block's 「…」 menu, as a key on it does (the parts library's menu, on the body), and gives its items. */
export async function openMenu(box: ParentNode): Promise<HTMLElement[]> {
  const more = box.querySelector(".ar-bmore") as HTMLElement;
  await act(async () => {
    more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await settle();
  return [...document.querySelectorAll<HTMLElement>(".ui-menu-item")];
}

/** A menu item's own words: its label, without what its mark says to a screen reader. */
export const labelOf = (item: Element): string =>
  [...item.childNodes]
    .filter((n) => n.nodeType === 3)
    .map((n) => n.textContent)
    .join("");

/** Chooses an item of an open menu by its words, and waits for what it does (the menu runs it once it has closed). */
export async function choose(items: readonly HTMLElement[], label: string): Promise<void> {
  const item = items.find((x) => labelOf(x) === label);
  if (!item) throw new Error(`no item ${label}`);
  await act(async () => item.click());
  await settle();
}
export const type = (input: HTMLInputElement | HTMLTextAreaElement, text: string): void => {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
