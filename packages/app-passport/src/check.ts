// 查验: what a person checks of someone else's 身份码 or 出示签证 code, by
// pol's rules, with nothing of their own: no identity, and no residence in
// the city the code names. A code is a pol/passport record header and its
// body, signed by the person's key on the spot and never written.
//
// What is checked, in order:
//   1. it reads as a pol/passport header and body, and the body is the one the header names;
//   2. the signature, against the signer's DID document (ctx.store.verify:
//      the key must be one of the DID's signing keys);
//   3. it was signed within the last 90 seconds, and not more than 60 seconds
//      ahead of this device's clock (V0.2's FRESH and SKEW);
//   4. for a visa, the named city's chain as this device can read it
//      (specs/city.md): resident, and coordinator. A device whose host does
//      not hold that city's records reads no chain; then residence is said to
//      be unchecked, not denied.

import type { City } from "@pol/device";
import { domain } from "@pol/locale/words";
import { base64urlDecode, bodyMatches, decode, encode, type Header, hasRole, type Value, type ValueMap } from "@pol/zu";

export const PASSPORT_TYPE = "pol/passport";
/** A code shows who someone is for this long (V0.2's FRESH). */
export const CODE_MS = 90_000;
/** A code signed this far ahead of the checker's clock does not count (V0.2's SKEW). */
export const SKEW_MS = 60_000;

/** What the checker learns of the city a visa names. */
export interface CheckedCity {
  readonly city: string;
  /** resident, coordinator, not: by the city's chain; unknown: this device reads no chain for the city. */
  readonly standing: "resident" | "coordinator" | "not" | "unknown";
}

export type Checked =
  | { readonly ok: true; readonly who: string; readonly at: number; readonly city: CheckedCity | undefined }
  | { readonly ok: false; readonly why: "read" | "sig" | "old" | "future" };

export interface CheckWith {
  readonly verify: (header: Header) => Promise<boolean>;
  readonly readCity: (did: string) => Promise<City>;
  readonly now: number;
}

const isMap = (v: Value): v is ValueMap => typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array);

/** Checks a code; see the top of this file for what. */
export async function checkCode(text: string, w: CheckWith): Promise<Checked> {
  let h: Header;
  let b: ValueMap;
  try {
    const read = decode(base64urlDecode(text.trim()));
    if (!isMap(read) || !isMap(read.h as Value) || !isMap(read.b as Value)) return { ok: false, why: "read" };
    h = read.h as Header;
    b = read.b as ValueMap;
    if (h.type !== PASSPORT_TYPE || typeof h.by !== "string" || !bodyMatches(h, encode(b))) return { ok: false, why: "read" };
  } catch {
    return { ok: false, why: "read" };
  }
  if (!(await w.verify(h).catch(() => false))) return { ok: false, why: "sig" };
  const at = Number(h.at);
  if (at > w.now + SKEW_MS) return { ok: false, why: "future" };
  if (w.now - at > CODE_MS) return { ok: false, why: "old" };
  const city = typeof b.city === "string" && b.city !== "" ? b.city : undefined;
  if (!city) return { ok: true, who: h.by, at, city: undefined };
  let town: City | undefined;
  try {
    town = await w.readCity(city);
  } catch {
    town = undefined;
  }
  const standing: CheckedCity["standing"] =
    !town || town.chain.length === 0
      ? "unknown"
      : !town.state.residents.has(h.by)
        ? "not"
        : hasRole(town.state, h.by, "coordinator")
          ? "coordinator"
          : "resident";
  return { ok: true, who: h.by, at, city: { city, standing } };
}

const tPassport = domain("passport");
const tPol = domain("pol-passport");

/** What the checker reads when a code does not count, in the person's words (V0.2's where it had them). */
export function whyNotChecked(why: Exclude<Checked, { ok: true }>["why"]): string {
  if (why === "old") return tPol("这个码过期了。");
  if (why === "future") return tPassport("码的时间无效");
  return tPol("这个码验不过。");
}
