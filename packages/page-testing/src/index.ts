// For a test of what is drawn on the page: the page's frame on a root that
// already has dsh's renderer and the words (packages/ui renderer.ts,
// locale.ts). It starts the layout's row (packages/client/ui-layout), which occupies `root`, and the
// city's (ui-city), whose session scope and useCity the frame needs, and
// mounts the renderer on a box in the document's body, as the page does
// (apps/web main.ts). `open` draws one entry of `main` with a `sub`, as the
// address of a page drawn by that entry would.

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

/** The city as the frame's tests take it: none, unless a test names one. */
const NO_CITY: UiCityConfig = { city: "", own: "", host: "", label: "本城", about: "", other: false, index: "" };

/**
 * Starts the frame on `root` (with dsh's renderer and the words on it), for as long as `root` stays up; with
 * `prefix`, the page shows another city at that prefix of the address (zumind 0157).
 */
export async function framed(root: Context, city: Partial<UiCityConfig> = {}, prefix = ""): Promise<Framed> {
  await root.plugin(row, { prefix });
  await root.plugin(UiCityService, { ...NO_CITY, ...city });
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
