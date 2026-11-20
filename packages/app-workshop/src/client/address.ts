// The workshop's addresses. Each of its pages has one of its own under
// /workshop: the list, 已装 (/workshop/installed), the page of a part that came
// with pol (/workshop/installed/<row id>), and an app's page
// (/workshop/<name> for one that came with pol, where V0.2's /kiln/<name>
// leads; /workshop/app/<ID> for any, as 出品 links to it). The layout keeps
// the history (ctx.layout), so a page can be linked and both the browser's back
// button and the page's own way back return to the list where it was
// scrolled to. Nothing here touches the DOM.

import { OWN, POL } from "../model.ts";

/** The workshop's own page: a key of `main`, and the address it registers with the layout. */
export const KEY = "workshop";
export const BASE = "/workshop";

const decoded = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

/** Where in the workshop an address's path is (what follows /workshop/, each part decoded; "" for the list); undefined for one outside it. */
export function inWorkshop(address: string): string | undefined {
  const match = /^\/workshop(?:\/(.*))?$/.exec(address.replace(/[?#].*$/, ""));
  if (!match) return undefined;
  return (match[1] ?? "")
    .split("/")
    .filter((part) => part !== "")
    .map(decoded)
    .join("/");
}

/** The address of a place in the workshop, `path` as inWorkshop gives it. */
export const addressOf = (path: string): string => (path === "" ? BASE : `${BASE}/${path.split("/").map(encodeURIComponent).join("/")}`);

/**
 * The workshop's pages by their address (what follows /workshop/): the list; 已装 (installed); the page of a
 * plugin that came with pol (installed/<row id>); an app's page, by its ID (app/<id>) or, for one that came with
 * pol, by its name (events). Anything else is no page.
 */
export type Place =
  | { readonly kind: "browse" }
  | { readonly kind: "installed" }
  | { readonly kind: "none" }
  | { readonly kind: "shipped"; readonly id: string }
  | { readonly kind: "app"; readonly id: string }
  | { readonly kind: "named"; readonly name: string };

export function placeOf(path: string): Place {
  const [first, second, ...more] = path.split("/").filter((part) => part !== "");
  if (first === undefined) return { kind: "browse" };
  if (more.length > 0) return { kind: "none" };
  if (first === "installed") return second === undefined ? { kind: "installed" } : { kind: "shipped", id: second };
  if (first === "app") return second === undefined ? { kind: "none" } : { kind: "app", id: second };
  return second === undefined ? { kind: "named", name: first } : { kind: "none" };
}

/** Where an app's page is: one that came with pol at its name, any other at its ID. */
export function pageOf(app: { readonly id: string; readonly publisher: string; readonly name: string }): string {
  return app.publisher === POL && !OWN.has(app.name) ? app.name : `app/${app.id}`;
}

/**
 * The app a person came to the workshop for: the workshop was opened from the address of one of V0.2's apps (the
 * page that says it is missing, 前往工坊; `from`) and that app is not here yet. Once it is installed, the page goes
 * back to that address. Undefined otherwise.
 */
export function cameForApp(
  from: string | undefined,
  appOf: (address: string) => string | undefined,
  has: (name: string) => boolean,
): string | undefined {
  if (from === undefined) return undefined;
  const name = appOf(from);
  return name !== undefined && !has(name) ? name : undefined;
}
