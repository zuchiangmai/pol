// An invitation reads the same from its link, the link's path and hash, its
// QR text and the code pasted alone; V0.2's links are known and refused.

import { bodyCid } from "@pol/zu";
import { expect, test } from "vitest";
import { invitationLink, readInvitation, whyNot } from "../src/invite.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const CID = bodyCid({ hash: new Uint8Array(32) }).toString();
const SECRET = "ab".repeat(32);
const CODE = `${CID}.${SECRET}`;
const WANT = { city: CITY, cid: CID, secret: SECRET };

test("a link, its path, its QR text and the pasted code read as the same invitation", () => {
  const link = invitationLink("https://city.example", WANT);
  expect(link).toBe(`https://city.example/join/${encodeURIComponent(CITY)}#${CODE}`);
  expect(readInvitation(link)).toEqual(WANT);
  // The shell hands the address it was opened at: the path and the hash.
  expect(readInvitation(`/join/${encodeURIComponent(CITY)}#${CODE}`)).toEqual(WANT);
  // The DID unescaped, a trailing slash, and the /passport/join/ form read too.
  expect(readInvitation(`https://other.example/join/${CITY}/#${CODE}`)).toEqual(WANT);
  expect(readInvitation(`/passport/join/${encodeURIComponent(CITY)}#${CODE}`)).toEqual(WANT);
  // A QR scanned carries the link as text, often with a line break after it.
  expect(readInvitation(`${link}\n`)).toEqual(WANT);
  // The code alone is for the city the page is in; with none, it is not enough.
  expect(readInvitation(` ${CODE} `, CITY)).toEqual(WANT);
  expect(readInvitation(CODE)).toEqual({ why: "broken" });
  // Upper-case hex reads as the same secret.
  expect(readInvitation(`${CID}.${SECRET.toUpperCase()}`, CITY)).toEqual(WANT);
});

test("V0.2's links are known and refused with a reason; other text is not an invitation", () => {
  const seed = "z".repeat(40);
  expect(readInvitation(`https://sibian.example/join/0123456789abcdef#${seed}`)).toEqual({ why: "old" });
  expect(readInvitation(`https://sibian.example/passport/join/0123456789abcdef#${seed}`)).toEqual({ why: "old" });
  expect(whyNot("old")).toContain("旧版的邀请链接");
  // A pol link with its hash cut off, or a code that is not one.
  expect(readInvitation(`/join/${encodeURIComponent(CITY)}`)).toEqual({ why: "broken" });
  expect(readInvitation(`/join/${encodeURIComponent(CITY)}#${CID}.abc`)).toEqual({ why: "broken" });
  expect(readInvitation(`/join/${encodeURIComponent(CITY)}#notacid.${SECRET}`)).toEqual({ why: "broken" });
  for (const text of ["", "hello", "https://city.example/events/x", "pol:meet:{}", `os:ticket:abc`]) {
    expect(readInvitation(text, CITY)).toEqual({ why: "kind" });
  }
});
