// 门票: what a person shows at an event's door, and what the host reads (V0.2's
// lib/ticket.ts, on pol's records and keys).
//
// A ticket is a record header the person's key signs on the spot and never
// writes: type ev/ticket, key the event's ref, to the event's city, body the
// empty map. It names that one event and nothing else, and it is not kept on
// the device or sent to the host: it travels only in the QR, as
// `os:ticket:<base64url of the header in DRISL>` (about 300 bytes). Signing it
// asks nothing in a dialog (zumind 0142: only cap/grant does): the app
// injects `keys` and lists ev/ticket in its grant's `keys.types`.
//
// The host reads it in two steps. `checkTicket` is synchronous and looks at
// the shape, the city, the event, the person if one is expected, and the time
// (signed at most 60 seconds before it is read, and not more than 5 seconds
// after: a screenshot is stale, a fast phone is early). `verifyTicket` adds
// the signature against the signer's DID document (ctx.store.verify), the
// moment the host scans it. The check-in the host then signs is the ev/seen
// record as before; the ticket is not attached to it (ev/seen has no field
// for it, and record shapes stay as they are).

import {
  base64urlDecode,
  base64urlEncode,
  bodyCid,
  decodeHeader,
  encode,
  type Header,
  isKey,
  type RecordInput,
  type ValueMap,
} from "@pol/zu";

export const TICKET_TYPE = "ev/ticket";
/** What a ticket's QR text starts with (V0.2's, so 活动's scanner knows one). */
export const TICKET_CODE = "os:ticket:";
/** A ticket counts when it was signed at most this long before the host reads it. */
export const TICKET_FRESH = 60_000;
/** A ticket signed this much after the host's clock still counts: the person's phone is a little fast. */
export const TICKET_EARLY = 5_000;

const EMPTY: ValueMap = {};
const MAX_CODE = 4096;

/**
 * Why a ticket does not count; "" when it does. bad: not a ticket, or its
 * signature does not check; city, event: another city's or another event's;
 * who: not the person it is shown for; old: signed more than 60 seconds ago
 * (a screenshot); early: signed after the host's clock (the phone's time is wrong).
 */
export type TicketWhy = "" | "bad" | "city" | "event" | "who" | "old" | "early";

/** A ticket as read from its code; its signature is not checked yet. */
export interface Ticket {
  readonly who: string;
  readonly city: string;
  /** The event's ref, `<host>~<key>`. */
  readonly event: string;
  /** When it was signed, in milliseconds by the person's clock. */
  readonly at: number;
  readonly header: Header;
}

/** Signs a record header with the person's key: the `sign` of ctx.keys, as an app with `keys` injected sees it. */
export type Sign = (input: RecordInput, body?: ValueMap) => Promise<Header>;

/** The header a ticket signs: by the person, to the city, at the event's ref, with the empty body. */
export function ticketInput(who: string, city: string, event: string, at: number): RecordInput {
  if (!isKey(event)) throw new Error(`not an event's ref: ${event}`);
  return { by: who, to: city, type: TICKET_TYPE, key: event, at, body: bodyCid(EMPTY) };
}

/** Signs a ticket for `event` in `city` now, and gives the text of its QR. */
export async function mintTicket(sign: Sign, who: string, city: string, event: string, at: number): Promise<string> {
  const header = await sign(ticketInput(who, city, event, at), EMPTY);
  return TICKET_CODE + base64urlEncode(encode(header));
}

/** Reads a ticket's code: the ticket, or undefined when the text is not one. Checks its shape only. */
export function readTicketCode(text: string): Ticket | undefined {
  const s = text.trim();
  if (!s.startsWith(TICKET_CODE) || s.length > MAX_CODE) return undefined;
  let bytes: Uint8Array;
  try {
    bytes = base64urlDecode(s.slice(TICKET_CODE.length));
  } catch {
    return undefined;
  }
  const header = decodeHeader(bytes);
  if (typeof header === "string") return undefined;
  if (header.type !== TICKET_TYPE || header.to === undefined || header.prev.length > 0) return undefined;
  if (header.body === null || !header.body.equals(bodyCid(EMPTY))) return undefined;
  const at = Number(header.at);
  if (!Number.isSafeInteger(at)) return undefined;
  return { who: header.by, city: header.to, event: header.key, at, header };
}

export interface TicketExpect {
  readonly city: string;
  /** The event's ref. */
  readonly event: string;
  /** The host's clock when the ticket is read. */
  readonly now: number;
  /** The person it is shown for, when the host knows already. */
  readonly who?: string;
}

/** Whether a ticket counts, without its signature. Synchronous. */
export function checkTicket(ticket: Ticket, expect: TicketExpect): TicketWhy {
  if (ticket.city !== expect.city) return "city";
  if (ticket.event !== expect.event) return "event";
  if (expect.who !== undefined && ticket.who !== expect.who) return "who";
  if (ticket.at > expect.now + TICKET_EARLY) return "early";
  if (expect.now - ticket.at > TICKET_FRESH) return "old";
  return "";
}

/** What reading a scanned ticket gives: who it is for (when it reads as a ticket), why it does not count ("" when it does), and the ticket. */
export interface TicketRead {
  readonly who: string;
  readonly why: TicketWhy;
  readonly ticket: Ticket | undefined;
}

/**
 * Reads and checks a scanned ticket: its shape and time first, then its
 * signature with `verify` (ctx.store.verify: the signer's DID document).
 */
export async function verifyTicket(text: string, expect: TicketExpect, verify: (header: Header) => Promise<boolean>): Promise<TicketRead> {
  const ticket = readTicketCode(text);
  if (!ticket) return { who: "", why: "bad", ticket: undefined };
  const why = checkTicket(ticket, expect);
  if (why !== "") return { who: ticket.who, why, ticket };
  const ok = await verify(ticket.header).catch(() => false);
  return { who: ticket.who, why: ok ? "" : "bad", ticket };
}
