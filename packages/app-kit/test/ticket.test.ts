// 门票: a ticket signed on the spot reads back for the host at the door; one
// for another event or city, one that is old or early, and one that was
// changed or signed by another key do not count.

import { decodeHeader, encode, randomSecretKey, secretKeySigner, signRecord, verifyRecord } from "@pol/zu";
import { expect, test } from "vitest";
import { checkTicket, mintTicket, readTicketCode, type Sign, TICKET_CODE, TICKET_FRESH, ticketInput, verifyTicket } from "../src/ticket.ts";

const ADA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const MAL = "did:zu:mmmmmmmmmmmmmmmmmmmmmmmm";
const CITY = "did:zu:cccccccccccccccccccccccc";
const EVENT = `${ADA}~talk`;
const T0 = 1_800_000_000_000;

const ada = secretKeySigner(randomSecretKey());
const mal = secretKeySigner(randomSecretKey());
const sign =
  (signer: typeof ada): Sign =>
  (input) =>
    signRecord(input, signer);
// As the store checks a header: the signature, and that the key is one of the signer's (here: Ada's key is Ada's).
const verify = async (h: Parameters<typeof verifyRecord>[0]): Promise<boolean> =>
  (await verifyRecord(h, { isKeyOf: (by, pub) => by === ADA && pub === ada.pub })).ok;
const expected = { city: CITY, event: EVENT, now: T0 + 2_000 };

test("a ticket signed now names its event and city, fits a QR, and counts at the door", async () => {
  const code = await mintTicket(sign(ada), ADA, CITY, EVENT, T0);
  expect(code.startsWith(TICKET_CODE)).toBe(true);
  expect(code.length).toBeLessThan(500);
  const ticket = readTicketCode(code);
  expect(ticket).toMatchObject({ who: ADA, city: CITY, event: EVENT, at: T0 });
  expect(checkTicket(ticket as NonNullable<typeof ticket>, { ...expected, who: ADA })).toBe("");
  expect(await verifyTicket(code, expected, verify)).toMatchObject({ who: ADA, why: "" });
});

test("another event's or city's ticket, or another person's, does not count", async () => {
  const code = await mintTicket(sign(ada), ADA, CITY, EVENT, T0);
  expect((await verifyTicket(code, { ...expected, event: `${ADA}~other` }, verify)).why).toBe("event");
  expect((await verifyTicket(code, { ...expected, city: "did:zu:dddddddddddddddddddddddd" }, verify)).why).toBe("city");
  expect((await verifyTicket(code, { ...expected, who: MAL }, verify)).why).toBe("who");
});

test("a ticket older than a minute is a screenshot; one from a fast phone is early", async () => {
  const code = await mintTicket(sign(ada), ADA, CITY, EVENT, T0);
  expect((await verifyTicket(code, { ...expected, now: T0 + TICKET_FRESH + 1 }, verify)).why).toBe("old");
  expect((await verifyTicket(code, { ...expected, now: T0 - 10_000 }, verify)).why).toBe("early");
  expect((await verifyTicket(code, { ...expected, now: T0 - 4_000 }, verify)).why).toBe("");
});

test("a forged ticket does not count: changed after signing, signed by another key, or not a ticket", async () => {
  const code = await mintTicket(sign(ada), ADA, CITY, EVENT, T0);
  const header = readTicketCode(code)?.header;
  if (!header) throw new Error("no header");
  // The same ticket with a later time written in: the signature no longer checks.
  const moved = { ...header, at: T0 + 30_000 };
  const changed = `${TICKET_CODE}${Buffer.from(encode(moved)).toString("base64url")}`;
  expect(await verifyTicket(changed, { ...expected, now: T0 + 30_000 }, verify)).toMatchObject({ who: ADA, why: "bad" });
  // Signed by Mallory's key in Ada's name: the key is not Ada's.
  const posed = await signRecord(ticketInput(ADA, CITY, EVENT, T0), mal);
  const forged = `${TICKET_CODE}${Buffer.from(encode(posed)).toString("base64url")}`;
  expect(typeof decodeHeader(encode(posed))).toBe("object");
  expect((await verifyTicket(forged, expected, verify)).why).toBe("bad");
  // Not a ticket at all.
  expect(await verifyTicket("os:ticket:xyz", expected, verify)).toEqual({ who: "", why: "bad", ticket: undefined });
  expect(await verifyTicket("pol:meet:{}", expected, verify)).toMatchObject({ why: "bad" });
  // A ticket whose signer cannot be checked (offline, no DID document) does not count either.
  expect((await verifyTicket(code, expected, () => Promise.reject(new Error("offline")))).why).toBe("bad");
});
