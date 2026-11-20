// Where this page is, as the links it hands out say it (V0.2's lib/address.js):
// the city's public address when the page has been told it, else the page's
// own; and which scanned links are pol's own, opened here. It reads the
// browser (location, localStorage, window.open), so only the interface
// plugin's apply calls it.

const KEY = "sibian:site";
const ORIGIN = /^https?:\/\/[^/?#\s]+$/;

interface Site {
  readonly at: string;
  readonly canonical: string;
  readonly aliases: readonly string[];
}

const hereOrigin = (): string => (typeof location === "undefined" ? "" : location.origin);

/** What this device was told of the page's public address, for this page's origin. */
function known(): Site | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Site> | null;
    if (v && v.at === hereOrigin() && typeof v.canonical === "string" && ORIGIN.test(v.canonical) && Array.isArray(v.aliases))
      return v as Site;
  } catch {
    /* Unreadable: the page's own address */
  }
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

/** Whether a link is this page's: the page's origin, its public one, or one it was known by. */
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

/* A scanned link of pol's own (an event, a live room, the archive…) opens here, on this device, as this person: one of
   this site moves within the page (what follows ? kept); one of another city's site opens in a new tab. Answers the
   address to go to here, or true when it was opened elsewhere; false for a link that is not pol's. */
const APP_LINK = /^\/(events|live|archive|passport|kiln|agora|garden|friends|embassy|clock|tape|health)(\/[^\s]*)?$/;
export function openLink(code: string): string | boolean {
  let u: URL;
  try {
    u = new URL(code.trim());
  } catch {
    return false;
  }
  const path = u.pathname.replace(/\/+$/, "");
  const join = /^\/(?:passport\/)?join\/([0-9a-f]{16})$/.exec(path);
  if (!/^https?:$/.test(u.protocol) || !(join || APP_LINK.test(path))) return false;
  /* An invitation link: its key after #, for 护照 (/passport/join/<city>) */
  if (ours(u.href)) return join ? `/passport/join/${join[1]}${u.hash}` : `${path}${u.search}`;
  window.open(u.href, "_blank", "noopener");
  return true;
}
