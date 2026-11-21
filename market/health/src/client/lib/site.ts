// The address the city's site goes by, for the links and codes 健康 writes for others to open (the self-service
// page's address in a device code, the WHOOP redirect): the canonical address this device last kept for this page's
// origin (`sibian:site`), else this page's own. Read where it is used, in the page's wiring (wire.ts, deps.ts).

const KEY = "sibian:site";
const ORIGIN = /^https?:\/\/[^/?#\s]+$/;

function canonical(): string {
  const here = typeof location === "undefined" ? "" : location.origin;
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as { at?: unknown; canonical?: unknown } | null;
    if (v && v.at === here && typeof v.canonical === "string" && ORIGIN.test(v.canonical)) return v.canonical;
  } catch {
    // Not readable: this page's own address.
  }
  return here;
}

/** The full address of a path of the city's site, as written for others to open. */
export const publicUrl = (path = "/"): string => new URL(path, `${canonical()}/`).href;
