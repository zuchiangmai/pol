const KEY = "sibian:site";
const ORIGIN = /^https?:\/\/[^/?#\s]+$/;

function canonical(): string {
  const here = typeof location === "undefined" ? "" : location.origin;
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as { at?: unknown; canonical?: unknown } | null;
    if (v && v.at === here && typeof v.canonical === "string" && ORIGIN.test(v.canonical)) return v.canonical;
  } catch {}
  return here;
}

export const publicUrl = (path = "/"): string => new URL(path, `${canonical()}/`).href;
