import { decodeInviteSecret, encodeInviteSecret, shortInviteLink } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { Cid, isHandle, normalizeHandle, toHex } from "@pol/zu";

export interface Invitation {
  readonly city: string;
  readonly cid: string;
  readonly secret: string;
  readonly handle?: string;
}

type NotInvitation = { readonly why: "kind" | "broken" | "old" };

const DID = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]{1,200}$/;
const V02_CITY = /^[0-9a-f]{16}$/;
const JOIN_CITY = /^\/(?:passport\/)?join\/([^/?#]+)\/?$/;
const JOIN_HERE = /^\/(?:passport\/)?join\/?$/;
const AT_HANDLE = /^(?:\/passport\/claim|\/(?!passport\/)([^/?#]+))?\/@([a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9]))\/?$/i;
const PLAIN_SLUG = /^[a-z]+(?:[-_][a-z0-9]+)*$/;
const PLACEHOLDER_ORIGIN = "https://invitation.invalid";

function readCode(code: string): { cid: string; secret: string } | undefined {
  const dot = code.indexOf(".");
  if (dot <= 0) return undefined;
  const cid = code.slice(0, dot);
  const bytes = decodeInviteSecret(code.slice(dot + 1));
  if (!bytes) return undefined;
  try {
    return { cid: Cid.parse(cid).toString(), secret: toHex(bytes) };
  } catch {
    return undefined;
  }
}

function readFragment(rawHash: string, rejectPlainSlug: boolean): { cid: string; secret: string } | undefined {
  let hash: string;
  try {
    hash = decodeURIComponent(rawHash);
  } catch {
    return undefined;
  }
  if (hash === "") return undefined;
  const withCid = readCode(hash);
  if (withCid) return withCid;
  if (rejectPlainSlug && PLAIN_SLUG.test(hash) && !/^[0-9a-f]{32}(?:[0-9a-f]{32})?$/.test(hash)) return undefined;
  const bytes = decodeInviteSecret(hash);
  return bytes ? { cid: "", secret: toHex(bytes) } : undefined;
}

function parseCitySegment(raw: string): { readonly ok: true; readonly city: string } | NotInvitation {
  let city: string;
  try {
    city = decodeURIComponent(raw);
  } catch {
    return { why: "broken" };
  }
  if (V02_CITY.test(city)) return { why: "old" };
  const byDid = DID.test(city);
  const byHandle = !byDid && city.includes(".") && isHandle(city);
  if (!byDid && !byHandle) return { why: "kind" };
  return { ok: true, city: byHandle ? normalizeHandle(city) : city };
}

function cityFromOrigin(url: URL, here: string): string {
  if (url.origin === PLACEHOLDER_ORIGIN) return here;
  if (typeof location !== "undefined" && url.origin === location.origin && here !== "") return here;
  if (url.hostname.includes(".") && isHandle(url.hostname)) return normalizeHandle(url.hostname);
  return here;
}

export function readInvitation(text: string, here = ""): Invitation | NotInvitation {
  const s = text.trim();
  if (s === "") return { why: "kind" };
  const alone = readCode(s);
  if (alone) return here === "" ? { why: "broken" } : { city: here, ...alone };
  if (!s.includes("/") && !s.includes(":") && !(PLAIN_SLUG.test(s) && !/^[0-9a-f]{32}(?:[0-9a-f]{32})?$/.test(s))) {
    const bare = decodeInviteSecret(s);
    if (bare) return here === "" ? { why: "broken" } : { city: here, cid: "", secret: toHex(bare) };
  }
  let url: URL;
  try {
    url = new URL(s, PLACEHOLDER_ORIGIN);
  } catch {
    return { why: "kind" };
  }
  const atMatch = AT_HANDLE.exec(url.pathname);
  if (atMatch?.[2]) {
    const token = readFragment(url.hash.slice(1), true);
    if (!token) return { why: "kind" };
    let targetCity = cityFromOrigin(url, here);
    if (atMatch[1]) {
      const parsed = parseCitySegment(atMatch[1]);
      if (!("ok" in parsed)) return parsed;
      targetCity = parsed.city;
    }
    if (targetCity === "") return { why: "broken" };
    return { city: targetCity, ...token, handle: atMatch[2].toLowerCase() };
  }
  if (JOIN_HERE.test(url.pathname)) {
    const token = readFragment(url.hash.slice(1), false);
    if (!token) return { why: "broken" };
    const targetCity = cityFromOrigin(url, here);
    return targetCity === "" ? { why: "broken" } : { city: targetCity, ...token };
  }
  const path = JOIN_CITY.exec(url.pathname);
  if (!path?.[1]) return { why: "kind" };
  const parsed = parseCitySegment(path[1]);
  if (!("ok" in parsed)) return parsed;
  const code = readFragment(url.hash.slice(1), false);
  return code ? { city: parsed.city, ...code } : { why: "broken" };
}

const tPassport = domain("passport");
const tPol = domain("pol-passport");

export function whyNot(why: NotInvitation["why"]): string {
  if (why === "old") return tPol("This invite link is from the old version and no longer works. Ask your inviter for a new one.");
  if (why === "broken") return tPassport("This link is incomplete.");
  return tPol("Not an invite code");
}

export const invitationLink = (origin: string, inv: Invitation, handle?: string): string => {
  const cleanHandle = handle !== undefined && handle !== "" && handle.includes(".") && isHandle(handle) ? normalizeHandle(handle) : "";
  const cityRef =
    cleanHandle !== ""
      ? cleanHandle
      : !inv.city.startsWith("did:") && inv.city.includes(".") && isHandle(inv.city)
        ? normalizeHandle(inv.city)
        : encodeURIComponent(inv.city);
  let originHost = "";
  try {
    originHost = new URL(origin).hostname.toLowerCase();
  } catch {}
  const sameHost = originHost !== "" && (originHost === cleanHandle || originHost === inv.city.toLowerCase());
  if (inv.handle) {
    return shortInviteLink(origin, inv.secret, { reservedHandle: inv.handle, ...(sameHost ? {} : { city: cityRef }) });
  }
  if (sameHost) return shortInviteLink(origin, inv.secret);
  return `${origin.replace(/\/+$/, "")}/join/${cityRef}#${encodeInviteSecret(inv.secret)}`;
};
