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
  expect(readInvitation(`/join/${encodeURIComponent(CITY)}#${CODE}`)).toEqual(WANT);
  expect(readInvitation(`https://other.example/join/${CITY}/#${CODE}`)).toEqual(WANT);
  expect(readInvitation(`/passport/join/${encodeURIComponent(CITY)}#${CODE}`)).toEqual(WANT);
  expect(readInvitation(`${link}\n`)).toEqual(WANT);
  expect(readInvitation(` ${CODE} `, CITY)).toEqual(WANT);
  expect(readInvitation(CODE)).toEqual({ why: "broken" });
  expect(readInvitation(`${CID}.${SECRET.toUpperCase()}`, CITY)).toEqual(WANT);
  const byHandle = invitationLink("https://city.example", WANT, "zuchiangmai.com");
  expect(byHandle).toBe(`https://city.example/join/zuchiangmai.com#${CODE}`);
  expect(readInvitation(byHandle)).toEqual({ city: "zuchiangmai.com", cid: CID, secret: SECRET });
  expect(readInvitation(`/passport/join/Zuchiangmai.com/#${CODE}`)).toEqual({
    city: "zuchiangmai.com",
    cid: CID,
    secret: SECRET,
  });
});

test("V0.2's links are known and refused with a reason; other text is not an invitation", () => {
  const seed = "z".repeat(40);
  expect(readInvitation(`https://sibian.example/join/0123456789abcdef#${seed}`)).toEqual({ why: "old" });
  expect(readInvitation(`https://sibian.example/passport/join/0123456789abcdef#${seed}`)).toEqual({ why: "old" });
  expect(whyNot("old")).toContain("旧版的邀请链接");
  expect(readInvitation(`/join/${encodeURIComponent(CITY)}`)).toEqual({ why: "broken" });
  expect(readInvitation(`/join/${encodeURIComponent(CITY)}#${CID}.abc`)).toEqual({ why: "broken" });
  expect(readInvitation(`/join/${encodeURIComponent(CITY)}#notacid.${SECRET}`)).toEqual({ why: "broken" });
  for (const text of ["", "hello", "https://city.example/events/x", "pol:meet:{}", `os:ticket:abc`]) {
    expect(readInvitation(text, CITY)).toEqual({ why: "kind" });
  }
});
