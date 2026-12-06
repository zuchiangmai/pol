import { appId } from "@pol/contract/market";
import { type InternalRoute, isSafeInternalRoute } from "@pol/contract/routes";
import { OWN, POL } from "../model.ts";

export const KEY = "workshop";
export const BASE = "/workshop";

const decoded = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

export function inWorkshop(address: string): string | undefined {
  const match = /^\/workshop(?:\/(.*))?$/.exec(address.replace(/[?#].*$/, ""));
  if (!match) return undefined;
  return (match[1] ?? "")
    .split("/")
    .filter((part) => part !== "")
    .map(decoded)
    .join("/");
}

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

export function pageOf(app: { readonly id: string; readonly publisher: string; readonly name: string }): string {
  return app.publisher === POL && !OWN.has(app.name) ? app.name : `app/${app.id}`;
}

export interface AppAsked {
  readonly name: string;
  readonly id?: string;
}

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

interface AppSent {
  readonly key: string;
  readonly back: InternalRoute;
}

export function sentForApp(search: string, path: string, has: (key: string) => boolean): AppSent | undefined {
  const back = new URLSearchParams(search).get("from");
  if (!isSafeInternalRoute(back)) return undefined;
  const place = placeOf(path);
  const key = place.kind === "named" ? place.name : place.kind === "app" ? place.id : undefined;
  if (key === undefined || has(key)) return undefined;
  return { key, back };
}
