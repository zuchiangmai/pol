const KEY = "sibian:site";
const ORIGIN = /^https?:\/\/[^/?#\s]+$/;

interface Site {
  readonly at: string;
  readonly canonical: string;
  readonly aliases: readonly string[];
}

const hereOrigin = (): string => (typeof location === "undefined" ? "" : location.origin);

function known(): Site | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Site> | null;
    if (v && v.at === hereOrigin() && typeof v.canonical === "string" && ORIGIN.test(v.canonical) && Array.isArray(v.aliases))
      return v as Site;
  } catch {}
  return null;
}

/** The origin links to this city are written with: invitation links, their QR codes. */
export const publicOrigin = (): string => known()?.canonical ?? hereOrigin();

/** The host as the page names it (no https://). */
export function shownHost(): string {
  try {
    return new URL(publicOrigin()).host;
  } catch {
    return "";
  }
}

function ours(url: string): boolean {
  let o: string;
  try {
    o = new URL(url).origin;
  } catch {
    return false;
  }
  if (o === hereOrigin()) return true;
  const k = known();
  return !!k && (o === k.canonical || k.aliases.includes(o));
}

const APP_LINK =
  /^\/(events|live|archive|passport|kiln|workshop|agora|garden|friends|embassy|curate|poap|echo|plaza|spaces|bulletin|sola|clock|tape|health|settings)(\/[^\s]*)?$/;
export function openLink(code: string): string | boolean {
  let u: URL;
  try {
    u = new URL(code.trim());
  } catch {
    return false;
  }
  const path = u.pathname.replace(/\/+$/, "");
  const join = /^\/(?:passport\/)?join\/([^/?#\s]+)$/.exec(path);
  if (!/^https?:$/.test(u.protocol) || !(join || APP_LINK.test(path))) return false;
  if (ours(u.href)) return join ? `/passport/join/${join[1]}${u.hash}` : `${path}${u.search}`;
  window.open(u.href, "_blank", "noopener");
  return true;
}
