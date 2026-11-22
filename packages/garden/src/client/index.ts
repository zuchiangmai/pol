// @pol/garden/client: garden's interface plugin on the device's page, as
// DeepSeek Harness writes one (its ui-slots README): a plain Cordis plugin
// that injects the slot registry and the layout. It registers a resident's
// page at /@name in `main` (key garden.person) and that address with the
// layout, and leaves a place in the page (garden.reader) for whatever app draws
// residents' pages: 花园's reader fills it. With nothing in that place the
// page says there is no garden to find. When this row unloads, the page, its
// address and its place go with it.

import { cell } from "@pol/app-kit/source";
import { domain } from "@pol/ui/words";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import { noGarden, type PersonFace, PersonPage, personAt } from "./person.tsx";

export const inject = ["slots", "layout"];

/** A resident's page in `main`, and the page's key. Not a short name (it has a dot), so no app's can be it. */
const KEY = "garden.person";

declare module "../../../ui/node_modules/@deepseek-ai/dsh-client-ui-slots/lib/types/index.js" {
  interface SlotMap {
    /** The place a resident's page leaves for an app that draws residents' pages (花园's reader): the name, and the page within their site. */
    "garden.reader": { kind: "list"; scope: "root"; owner: { readonly sub: string } };
  }
}

export function apply(ctx: Context): void {
  const tOs = domain("os");
  // The words' revision: what an app draws in V0.2's box takes its words when drawn, so it is drawn afresh in new ones.
  const words = cell(0);
  ctx.on("locale/change", (revision) => words.set(revision));
  // Whether an app reads residents' pages: something is registered in the place this page leaves for it.
  const readers = cell(false);
  const readersNow = (): void => readers.set(ctx.slots.entriesOfSlot("garden.reader").length > 0);
  ctx.effect(() => ctx.slots.subscribe("garden.reader", readersNow), "garden.readers");
  readersNow();
  // Whether a reader may still come: 花园 is installed here and on, or the device has not said yet which apps it has.
  const coming = cell(true);
  const appsNow = (): void => {
    const apps = (ctx.get("apps", false) as { list(): readonly { name: string; enabled?: boolean }[] } | undefined)?.list() ?? [];
    coming.set(apps.length === 0 || apps.some((a) => a.name === "garden" && a.enabled !== false));
  };
  ctx.on("apps/changed", appsNow);
  appsNow();

  const face: PersonFace = {
    hooks: { words, readers, coming },
    none: (name) => noGarden(name, tOs("未找到花园")),
    report: (err) => ctx.logger("garden").warn(err),
  };
  ctx.slots.inject("main", () =>
    ctx.slots.register(
      {
        name: "main",
        key: KEY,
        locale: "pol-shell",
        children: { "garden.reader": { kind: "list", scope: "root" } },
        inject: () => face,
      },
      PersonPage,
    ),
  );
  ctx.layout.page({
    key: KEY,
    prefixes: ["/@"],
    title: (path) => `@${personAt(path.slice(2)).name}`,
    wide: true,
  });
}
