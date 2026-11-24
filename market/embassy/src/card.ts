// The city's card as 大使馆 reads and changes it. The city signs its card
// (pol/city, key "card": name, about, logo, admit, listed, asked) to itself;
// `listed: false` keeps it off the public list (zumind 0153), and a card
// without it is listed. A coordinator in office changes it by signing
// pol/card to the city with the fields to change; the city's host signs the
// card again with them (packages/host cities.ts `takeCard`, the authority:
// what it does not take is not taken).
// Until the host's card comes back, this device shows the card as the host
// will sign it: each pol/card by a coordinator in office written after the
// card's `asked`, oldest first, on top of the card.

export const CARD_TYPE = "pol/city";
export const CARD_KEY = "card";
/** A coordinator's word for the city's card. */
export const ASK_TYPE = "pol/card";

/** The longest name, description and logo (a data: URL) a card takes; the host's CARD_LIMITS. */
export const LIMITS = { name: 40, about: 200, logo: 200_000 } as const;
const LOGO = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

export interface Change {
  readonly name?: string;
  readonly about?: string;
  readonly logo?: string;
  /** "open": every join is admitted at once; "manual": coordinators admit. */
  readonly admit?: "open" | "manual";
  /** On (true) or off (false) the public list. */
  readonly listed?: boolean;
}

/** The fields a pol/card body asks to change, as the host reads them (cities.ts `cardChange`); undefined when none. */
export function changeOf(body: Readonly<Record<string, unknown>> | undefined): Change | undefined {
  if (!body) return undefined;
  const out: { -readonly [K in keyof Change]: Change[K] } = {};
  const { name, about, logo, admit, listed } = body;
  if (admit !== undefined) {
    if (admit !== "open" && admit !== "manual") return undefined;
    out.admit = admit;
  }
  if (listed !== undefined) {
    if (typeof listed !== "boolean") return undefined;
    out.listed = listed;
  }
  if (name !== undefined) {
    if (typeof name !== "string" || name.trim() === "" || [...name.trim()].length > LIMITS.name) return undefined;
    out.name = name.trim();
  }
  if (about !== undefined) {
    if (typeof about !== "string" || [...about.trim()].length > LIMITS.about) return undefined;
    out.about = about.trim();
  }
  if (logo !== undefined) {
    if (typeof logo !== "string" || logo.length > LIMITS.logo || (logo !== "" && !LOGO.test(logo))) return undefined;
    out.logo = logo;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** One pol/card to the city. */
export interface Ask {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly change: Change;
  /** Written here and not yet kept by the city's host. */
  readonly pending: boolean;
}

/** The card as the city signed it, and the words for it this device holds. */
export interface CardRead {
  readonly name: string;
  readonly about: string;
  readonly logo: string;
  /** How joins are admitted; empty while the card says nothing. */
  readonly admit: "open" | "manual" | "";
  /** On the public list: false only when the card says `listed: false`. */
  readonly listed: boolean;
  /** The time of the newest pol/card the city took; 0 when it took none. */
  readonly asked: number;
  /** Every pol/card to the city whose body asks for something a card takes, oldest first. */
  readonly asks: readonly Ask[];
}

export const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** A coordinator's change of one of the city's keys, as the city logged it (pol/keys, key: the service): never the key. */
export interface KeyChange {
  readonly id: string;
  readonly at: number;
  readonly by: string;
  /** V0.2's key kind: deepseek (the ai service) or soniox (stt). */
  readonly what: string;
  /** A key is set now; false: the city went back to the host's own. */
  readonly on: boolean;
}

export const KIND_OF: Readonly<Record<string, string>> = { ai: "deepseek", stt: "soniox", art: "openrouter" };

/** The card as the host will sign it once it has every word here: those by a coordinator now, after the card's `asked`. */
export function cardNow(
  read: CardRead,
  coordinator: (did: string) => boolean,
): { name: string; about: string; logo: string; admit: "open" | "manual" | ""; listed: boolean } {
  let { name, about, logo, admit, listed } = read;
  for (const ask of read.asks) {
    if (ask.at <= read.asked || !coordinator(ask.by)) continue;
    name = ask.change.name ?? name;
    about = ask.change.about ?? about;
    logo = ask.change.logo ?? logo;
    admit = ask.change.admit ?? admit;
    listed = ask.change.listed ?? listed;
  }
  return { name, about, logo, admit, listed };
}
