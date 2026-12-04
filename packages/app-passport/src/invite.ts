import { domain } from "@pol/locale/words";
import { Cid, isHandle, normalizeHandle } from "@pol/zu";

/** An invitation read from text: the city it admits to, and the code a join carries. */
export interface Invitation {
  readonly city: string;
  /** The invitation record's CID. */
  readonly cid: string;
  /** The secret, 64 hex characters (32 bytes). */
  readonly secret: string;
}

type NotInvitation = { readonly why: "kind" | "broken" | "old" };

const DID = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]{1,200}$/;
const SECRET = /^[0-9a-f]{64}$/;
const V02_CITY = /^[0-9a-f]{16}$/;
const JOIN = /^\/(?:passport\/)?join\/([^/?#]+)\/?$/;

function readCode(code: string): { cid: string; secret: string } | undefined {
  const dot = code.indexOf(".");
  if (dot <= 0) return undefined;
  const cid = code.slice(0, dot);
  const secret = code.slice(dot + 1).toLowerCase();
  if (!SECRET.test(secret)) return undefined;
  try {
    return { cid: Cid.parse(cid).toString(), secret };
  } catch {
    return undefined;
  }
}

/**
 * Reads an invitation from what a person has: a link (whole, or only its path
 * and `#`), the text of its QR, or the code pasted alone, which is for `here`
 * (the city the page is in). Pure.
 */
export function readInvitation(text: string, here = ""): Invitation | NotInvitation {
  const s = text.trim();
  if (s === "") return { why: "kind" };
  const alone = readCode(s);
  if (alone) return here === "" ? { why: "broken" } : { city: here, ...alone };
  let url: URL;
  try {
    url = new URL(s, "https://invitation.invalid");
  } catch {
    return { why: "kind" };
  }
  const path = JOIN.exec(url.pathname);
  if (!path?.[1]) return { why: "kind" };
  let city: string;
  try {
    city = decodeURIComponent(path[1]);
  } catch {
    return { why: "broken" };
  }
  if (V02_CITY.test(city)) return { why: "old" };
  const byDid = DID.test(city);
  const byHandle = !byDid && city.includes(".") && isHandle(city);
  if (!byDid && !byHandle) return { why: "kind" };
  const target = byHandle ? normalizeHandle(city) : city;
  const code = readCode(decodeURIComponent(url.hash.slice(1)));
  return code ? { city: target, ...code } : { why: "broken" };
}

const tPassport = domain("passport");
const tPol = domain("pol-passport");

/** What a person reads when text is not an invitation, in the person's words (V0.2's where it had them). */
export function whyNot(why: NotInvitation["why"]): string {
  if (why === "old") return tPol("This invite link is from the old version and no longer works. Ask your inviter for a new one.");
  if (why === "broken") return tPassport("This link is incomplete.");
  return tPol("Not an invite code");
}

/** The link an invitation travels in, preferring a confirmed city domain handle when available. */
export const invitationLink = (origin: string, inv: Invitation, handle?: string): string => {
  const cleanHandle = handle !== undefined && handle !== "" && handle.includes(".") && isHandle(handle) ? normalizeHandle(handle) : "";
  const cityRef =
    cleanHandle !== ""
      ? cleanHandle
      : !inv.city.startsWith("did:") && inv.city.includes(".") && isHandle(inv.city)
        ? normalizeHandle(inv.city)
        : encodeURIComponent(inv.city);
  return `${origin}/join/${cityRef}#${inv.cid}.${inv.secret}`;
};
