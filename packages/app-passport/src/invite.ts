// How an invitation reaches the passport, as text. The embassy (market/embassy)
// makes one: an invitation record holding the hash of a secret, and a code
// `<CID of that record>.<the secret in hex>`. It travels as a link,
// `<origin>/join/<city DID>#<code>`, as the QR of that link, or as the code
// pasted on its own (then it is for the city the page is in). What follows `#`
// never reaches a server.
//
// V0.2's links, `/join/<16 hex>#<seed>` and `/passport/join/<16 hex>#<seed>`,
// are recognised and refused with a reason: they name a V0.2 city by the
// first 16 hex of its founding record and carry the seed of a one-time key
// that signed V0.2's polis/admit. pol's cities are DIDs, and pol admits a join
// only when it carries a secret whose hash an invitation record holds
// (specs/city.md rule 3); neither the city nor the secret can be worked out
// from a V0.2 link, so nothing of it can be honoured but the fact that it is one.

import { domain } from "@pol/locale/words";
import { Cid } from "@pol/zu";

/** An invitation read from text: the city it admits to, and the code a join carries. */
export interface Invitation {
  readonly city: string;
  /** The invitation record's CID. */
  readonly cid: string;
  /** The secret, 64 hex characters (32 bytes). */
  readonly secret: string;
}

/** Why text is not an invitation: not one at all, one without its code or city, or one of V0.2's links. */
export type NotInvitation = { readonly why: "kind" | "broken" | "old" };

const DID = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]{1,200}$/;
const SECRET = /^[0-9a-f]{64}$/;
const V02_CITY = /^[0-9a-f]{16}$/;
const JOIN = /^\/(?:passport\/)?join\/([^/?#]+)\/?$/;

/** Reads `<cid>.<hex>`: the code an invitation's link carries after `#`. */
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
  if (!DID.test(city)) return { why: "kind" };
  const code = readCode(decodeURIComponent(url.hash.slice(1)));
  return code ? { city, ...code } : { why: "broken" };
}

const tPassport = domain("passport");
const tPol = domain("pol-passport");

/** What a person reads when text is not an invitation, in the person's words (V0.2's where it had them). */
export function whyNot(why: NotInvitation["why"]): string {
  if (why === "old") return tPol("这是旧版的邀请链接，已不能使用。请向邀请人要一个新的邀请链接。");
  if (why === "broken") return tPassport("链接不完整");
  return tPol("不是邀请码");
}

/** The link an invitation travels in, as the embassy writes it. */
export const invitationLink = (origin: string, inv: Invitation): string =>
  `${origin}/join/${encodeURIComponent(inv.city)}#${inv.cid}.${inv.secret}`;
