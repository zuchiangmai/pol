import { CARD_ASK_TYPE, type CardChange, CITY_CARD_KEY, CITY_CARD_TYPE, cardChange } from "@pol/contract/city";

export const CARD_TYPE = CITY_CARD_TYPE;
export const CARD_KEY = CITY_CARD_KEY;
export const ASK_TYPE = CARD_ASK_TYPE;

type Change = CardChange;

export const changeOf = cardChange;

export interface Ask {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly change: Change;
  readonly pending: boolean;
}

export interface CardRead {
  readonly name: string;
  readonly tagline: string;
  readonly about: string;
  readonly logo: string;
  readonly admit: "open" | "manual" | "";
  readonly listed: boolean;
  readonly asked: number;
  readonly closed: number;
  readonly asks: readonly Ask[];
}

export const text = (v: unknown): string => (typeof v === "string" ? v : "");

export interface KeyChange {
  readonly id: string;
  readonly at: number;
  readonly by: string;
  readonly what: string;
  readonly on: boolean;
}

export const KIND_OF: Readonly<Record<string, string>> = { ai: "deepseek", stt: "soniox", art: "openrouter" };

export function cardNow(
  read: CardRead,
  coordinator: (did: string) => boolean,
): { name: string; tagline: string; about: string; logo: string; admit: "open" | "manual" | ""; listed: boolean; closed: number } {
  let { name, tagline, about, logo, admit, listed, closed } = read;
  for (const ask of read.asks) {
    if (ask.at <= read.asked || !coordinator(ask.by)) continue;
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
