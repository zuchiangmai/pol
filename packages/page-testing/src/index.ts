import { type UiCityConfig, UiCityService } from "@pol/ui-city";
import type { Drawn } from "@pol/ui-layout";
import * as row from "@pol/ui-layout/client";
import type { Context } from "cordis";

export interface Framed {
  /** What the renderer draws the root into, in the document's body. */
  readonly box: HTMLElement;
  /** Draws the entry of `main` under `key`, given `sub`: a move to a page drawn by that entry. */
  open(key: string, sub?: string): void;
}

const NO_CITY: UiCityConfig = { city: "", own: "", host: "", label: "This city", about: "", other: false, index: "" };

/**
 * Starts the frame on `root` (with dsh's renderer and the words on it), for as long as `root` stays up; with
 * `prefix`, the page shows another city at that prefix of the address (zumind 0157).
 */
export async function framed(root: Context, city: Partial<UiCityConfig> = {}, prefix = ""): Promise<Framed> {
  await root.use(row, { prefix });
  await root.use(UiCityService, { ...NO_CITY, ...city });
  let wanted: Drawn = { key: "", sub: "" };
  let moves = 0;
  root.layout.page({ key: "test.open", prefixes: ["/test.open/"], title: () => undefined, draws: () => [wanted] });
  const box = document.createElement("div");
  document.body.append(box);
  root.effect(() => root.uiRenderer.mount(box), "test.mount");
  return {
    box,
    open(key, sub = "") {
      wanted = { key, sub };
      moves += 1;
      root.layout.go(`/test.open/${moves}`);
    },
  };
}

declare global {
  interface Window {
    readonly happyDOM: { setViewport(viewport: { readonly width: number; readonly height: number }): void };
  }
}

/** In happy-dom, draws the page as wide as a phone (390 pixels) or as a computer (1440): the desktop's home differs between them. */
export const viewport = (kind: "phone" | "computer"): void =>
  window.happyDOM.setViewport(kind === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 });
