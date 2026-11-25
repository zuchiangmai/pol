// Draws 档案馆's page as its registration would, over the made-up archive of
// archive.ts: the standard kit, the plugin's face with made-up actions that
// say what they were asked, `t` for 档案馆's words. For the screens and the
// page's tests; they pin the words to the source (zh-Hans) and TZ to UTC.

import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Materials } from "../../src/client/materials.tsx";
import { ArchivePage } from "../../src/client/page.tsx";
import type { ArchivePref } from "../../src/model.ts";
import { archiveOf, type Shape } from "./archive.ts";
import * as data from "./data.ts";

let root: Root | undefined;
/** Takes away what was drawn last. */
export async function unmount(): Promise<void> {
  await act(async () => root?.unmount());
  root = undefined;
}

/** What the plugin hands the page, over the made-up archive; the actions are made-up, and say what they were asked. */
export function faceOf(shape: Shape & { readonly pref?: ArchivePref }, asked: unknown[][] = []) {
  const note =
    (name: string, answer: unknown = undefined) =>
    async (...args: unknown[]) => {
      asked.push([name, ...args]);
      return answer;
    };
  let typed = "";
  return {
    useArchive: hookOf(cell(archiveOf(shape))),
    usePref: hookOf(cell(shape.pref ?? {})),
    useNames: hookOf(cell({ of: data.nameOf })),
    setPref: note("setPref"),
    newChannel: note("newChannel", data.TOPIC),
    connect: note("connect"),
    edit: note("edit"),
    setStatus: note("setStatus"),
    comment: note("comment"),
    mark: note("mark"),
    design: note("design", {}),
    fillCard: note("fillCard"),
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
    came: () => undefined,
    back: () => {},
    at: () => 0,
    typed: {
      get: () => typed,
      set: (v: string) => {
        typed = v;
      },
    },
  };
}

export const kit = () =>
  standardKit({
    useApps: hookOf([{ id: "a", name: "archive", title: "档案馆", publisher: "pol", enabled: true }]),
    useFile: (cid: string) => (cid ? `blob:${cid}` : undefined),
    useName: ((did: string) => data.nameOf(did)) as ReturnType<typeof standardKit>["useName"],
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
  over: object = {},
): Promise<HTMLElement> {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  const props = { ...kit(), ...faceOf(shape, asked), sub, t: domain("archive"), ...over };
  await act(async () => root?.render(createElement(ArchivePage, props as never)));
  await settle();
  if (then) {
    await act(async () => then(box));
    await settle();
  }
  return box;
}

export async function materials(
  sub: string,
  shape: Shape & { readonly pref?: ArchivePref; readonly variant?: "public" | "manage" } = {},
  then?: (box: HTMLElement) => void | Promise<void>,
  asked?: unknown[][],
): Promise<HTMLElement> {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  const props = { ...kit(), ...faceOf(shape, asked), sub, variant: shape.variant, t: domain("archive") };
  await act(async () => root?.render(createElement(Materials, props as never)));
  await settle();
  if (then) {
    await act(async () => then(box));
    await settle();
  }
  return box;
}

export const click = (box: ParentNode, selector: string): void => (box.querySelector(selector) as HTMLElement).click();
export const type = (input: HTMLInputElement | HTMLTextAreaElement, text: string): void => {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
