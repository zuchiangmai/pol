import { appId } from "@pol/contract/market";
import { type InternalRoute, isSafeInternalRoute } from "@pol/contract/routes";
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

type Place =
  | { readonly kind: "browse" }
  | { readonly kind: "installed" }
  | { readonly kind: "system" }
  | { readonly kind: "none" }
  | { readonly kind: "shipped"; readonly id: string }
  | { readonly kind: "app"; readonly id: string }
  | { readonly kind: "named"; readonly name: string };

export function placeOf(path: string): Place {
  const [first, second, ...more] = path.split("/").filter((part) => part !== "");
  if (first === undefined) return { kind: "browse" };
  if (more.length > 0) return { kind: "none" };
  if (first === "installed") return second === undefined ? { kind: "installed" } : { kind: "shipped", id: second };
  if (first === "system") return second === undefined ? { kind: "system" } : { kind: "none" };
  if (first === "app") return second === undefined ? { kind: "none" } : { kind: "app", id: second };
  return second === undefined ? { kind: "named", name: first } : { kind: "none" };
}

/** Where an app's page is: one that came with pol at its name, any other at its ID. */
export function pageOf(app: { readonly id: string; readonly publisher: string; readonly name: string }): string {
  return app.publisher === POL && !OWN.has(app.name) ? app.name : `app/${app.id}`;
}

/** An app not on this device, as the address it was opened at names it (ctx.layout lead `app`). */
export interface AppAsked {
  readonly name: string;
  readonly id?: string;
}

/**
 * The app a person came to the workshop for: the workshop was opened from the address of an app that is not here
 * (the page that says it is missing, 前往工坊; `from`) onto that same app's page in the workshop (`path`, as
 * inWorkshop gives it: `app/<ID>` or its name), and the app is not here yet. Once it is installed, the page goes back
 * to that address. Undefined otherwise: the list, 已装, or another app's page is no errand for that app, so nothing
 * happens there by itself when it arrives (a move to the list from an app's page, while the device's apps are still
 * being read, must not send the person back there).
 */
export function cameForApp(
  from: string | undefined,
  path: string,
  appOf: (address: string) => AppAsked | undefined,
  has: (key: string) => boolean,
): AppAsked | undefined {
  if (from === undefined) return undefined;
  const asked = appOf(from);
  if (asked === undefined || (asked.name === "" && asked.id === undefined)) return undefined;
  const place = placeOf(path);
  const id = asked.id ?? (asked.name === "" ? undefined : appId(POL, asked.name));
  const same = (place.kind === "app" && place.id === id) || (place.kind === "named" && asked.name !== "" && place.name === asked.name);
  if (!same) return undefined;
  return has(asked.name === "" ? (asked.id ?? "") : asked.name) ? undefined : asked;
}

/** An app another page of this site sent the person to install, and the page to come back to once it is here. */
export interface AppSent {
  readonly key: string;
  readonly back: InternalRoute;
}

/**
 * The app a page sent the person to the workshop for with `?from=` (an event's create or settings page, going to
 * switch on a capability): the workshop's page of one app (`path`, as inWorkshop gives it), not here yet, and the first
 * `from` of `search` a safe page of this site. Undefined for the list, 已装, 系统, an app already here, or no safe from.
 */
export function sentForApp(search: string, path: string, has: (key: string) => boolean): AppSent | undefined {
  const back = new URLSearchParams(search).get("from");
  if (!isSafeInternalRoute(back)) return undefined;
  const place = placeOf(path);
  const key = place.kind === "named" ? place.name : place.kind === "app" ? place.id : undefined;
  if (key === undefined || has(key)) return undefined;
  return { key, back };
}
