// The city's card as 大使馆 reads and changes it. The city signs its card
// (pol/city, key "card": name, tagline, about, logo, admit, listed, asked, closed) to itself;
// `listed: false` keeps it off the public list (zumind 0153), and a card
// without it is listed. A coordinator in office changes it by signing
// pol/card to the city with the fields to change; the city's host signs the
// card again with them (packages/host cities.ts `takeCard`, the authority:
// what it does not take is not taken).
// Until the host's card comes back, this device shows the card as the host
// will sign it: each pol/card by a coordinator in office written after the
// card's `asked`, oldest first, on top of the card.

import { CARD_ASK_TYPE, CARD_LIMITS, type CardChange, CITY_CARD_KEY, CITY_CARD_TYPE, cardChange } from "@pol/contract/city";

export const CARD_TYPE = CITY_CARD_TYPE;
export const CARD_KEY = CITY_CARD_KEY;
/** A coordinator's word for the city's card. */
export const ASK_TYPE = CARD_ASK_TYPE;

/** The longest name, tagline, description and logo (a data: URL) a card takes; the host's. */
export const LIMITS = CARD_LIMITS;

/** What a pol/card asks the card to become (@pol/contract city.ts). */
export type Change = CardChange;

/** The fields a pol/card body asks to change, as the host reads them (@pol/contract city.ts `cardChange`); undefined when none. */
export const changeOf = cardChange;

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
  readonly tagline: string;
  readonly about: string;
  readonly logo: string;
  /** How joins are admitted; empty while the card says nothing. */
  readonly admit: "open" | "manual" | "";
  /** On the public list: false only when the card says `listed: false`. */
  readonly listed: boolean;
  /** The time of the newest pol/card the city took; 0 when it took none. */
  readonly asked: number;
  /** When the city was closed (zumind 0184); 0 while it is open. */
  readonly closed: number;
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
): { name: string; tagline: string; about: string; logo: string; admit: "open" | "manual" | ""; listed: boolean; closed: number } {
  let { name, tagline, about, logo, admit, listed, closed } = read;
  for (const ask of read.asks) {
    if (ask.at <= read.asked || !coordinator(ask.by)) continue;
    // A closed city's card changes only to open the city again.
    if (closed !== 0 && ask.change.closed !== false) continue;
    if (ask.change.closed !== undefined) closed = ask.change.closed ? closed || ask.at : 0;
    name = ask.change.name ?? name;
    tagline = ask.change.tagline ?? tagline;
    about = ask.change.about ?? about;
    logo = ask.change.logo ?? logo;
    admit = ask.change.admit ?? admit;
    listed = ask.change.listed ?? listed;
  }
  return { name, tagline, about, logo, admit, listed, closed };
}
