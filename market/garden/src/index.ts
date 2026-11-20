// 园地: a person's own site, made of their signed records written to the city.
//
//   site/card   by its owner; key "card": a name, a bio, a few links, an avatar
//   site/page   by its owner; key: the page's id (a-z, 0-9); its blocks and a plain text
//   site/index  by its owner; key "site": one published version, naming its pages
//   garden/name by anyone, visitor or resident (zumind 0161); key: the name they take. The city's host decides
//               who holds a name; with one, the site is at /@name.
//
// There is no office here: a site is whatever its owner signed, so a card or
// a page is read only under the DID that signed it. The app hands the page
// its model (model.ts, site.ts); its interface plugin (client/) draws the
// editor at /garden and a visitor's page at /@name.

import type { Grants } from "@pol/app-kit";
import { PAGE_SERVICES } from "@pol/app-kit";
import { filesOf } from "./files.ts";
import { LOCAL, TYPES } from "./records.ts";
import { type Ctx, gardenOf } from "./site.ts";

export { types } from "./types.ts";

export const name = "garden";
/** Files are needed (pictures, a cover, an avatar, videos); the link service only for a bookmark's card. */
export const inject = { required: [...PAGE_SERVICES, "garden", "data", "random", "files"], optional: ["svc.link"] } as const;
export const grants: Grants = {
  keys: { types: [...TYPES] },
  data: { read: [...LOCAL], write: [...LOCAL] },
  files: { write: ["image/*", "video/*"] },
};

export function apply(ctx: Ctx): void {
  ctx.views.show("garden", gardenOf(ctx, filesOf(ctx.files)));
  // The shell draws /@name when an app shows a reader there (packages/ui UiService hasPerson, which counts only the views
  // that came with pol): this one says so. The reader itself is the interface plugin's (client/index.ts), from the model.
  ctx.views.show("garden.read", { sources: {} });
}
