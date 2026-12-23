import { encodeInviteSecret, newInviteSecret, shortInviteLink } from "@pol/app-kit";
import { bodyCid, toHex } from "@pol/zu";
import { expect, test } from "vitest";
import { invitationLink, readInvitation, whyNot } from "../src/invite.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const CID = bodyCid({ hash: new Uint8Array(32) }).toString();
const SECRET_32 = "ab".repeat(32);
const SECRET_16_BYTES = newInviteSecret(() =>
  Uint8Array.from([0x1a, 0x2b, 0x3c, 0x4d, 0x5e, 0x6f, 0x70, 0x81, 0x92, 0xa3, 0xb4, 0xc5, 0xd6, 0xe7, 0xf8, 0x09]),
);
const SECRET_16 = toHex(SECRET_16_BYTES);
const TOKEN_22 = encodeInviteSecret(SECRET_16_BYTES);
const LEGACY_CODE = `${CID}.${SECRET_32}`;
const LEGACY_WANT = { city: CITY, cid: CID, secret: SECRET_32 };

test("short ~48-char reserved visa and general invite URLs encode 16-byte secrets in 22-char base64url without DID or CID", () => {
  expect(TOKEN_22).toHaveLength(22);
  const reservedUrl = shortInviteLink("https://zuchiangmai.com", `${CID}.${SECRET_16}`, { reservedHandle: "ray" });
  expect(reservedUrl).toBe(`https://zuchiangmai.com/@ray#${TOKEN_22}`);
  expect(reservedUrl.length).toBeLessThanOrEqual(52);
  expect(readInvitation(reservedUrl)).toEqual({
    city: "zuchiangmai.com",
    cid: "",
    secret: SECRET_16,
    handle: "ray",
  });
  expect(readInvitation(`/@ray#${TOKEN_22}`, CITY)).toEqual({
    city: CITY,
    cid: "",
    secret: SECRET_16,
    handle: "ray",
  });
  expect(readInvitation(`/passport/claim/@ray#${TOKEN_22}`, CITY)).toEqual({
    city: CITY,
    cid: "",
    secret: SECRET_16,
    handle: "ray",
  });
  expect(readInvitation(`https://zuchiangmai.com/passport/claim/@ray#${TOKEN_22}`)).toEqual({
    city: "zuchiangmai.com",
    cid: "",
    secret: SECRET_16,
    handle: "ray",
  });

  const generalUrl = shortInviteLink("https://zuchiangmai.com", `${CID}.${SECRET_16}`);
  expect(generalUrl).toBe(`https://zuchiangmai.com/join#${TOKEN_22}`);
  expect(generalUrl.length).toBeLessThanOrEqual(53);
  expect(readInvitation(generalUrl)).toEqual({
    city: "zuchiangmai.com",
    cid: "",
    secret: SECRET_16,
  });
  expect(readInvitation(`/join#${TOKEN_22}`, CITY)).toEqual({
    city: CITY,
    cid: "",
    secret: SECRET_16,
  });
  expect(readInvitation(` ${TOKEN_22} `, CITY)).toEqual({
    city: CITY,
    cid: "",
    secret: SECRET_16,
  });

  const crossCity = invitationLink("https://city.example", { city: CITY, cid: CID, secret: SECRET_16 });
  expect(crossCity).toBe(`https://city.example/join/${encodeURIComponent(CITY)}#${TOKEN_22}`);
  expect(readInvitation(crossCity)).toEqual({ city: CITY, cid: "", secret: SECRET_16 });

  const sameOriginByHandle = invitationLink("https://zuchiangmai.com", { city: CITY, cid: CID, secret: SECRET_16 }, "zuchiangmai.com");
  expect(sameOriginByHandle).toBe(`https://zuchiangmai.com/join#${TOKEN_22}`);

  const crossOriginByHandle = invitationLink("https://city.example", { city: CITY, cid: CID, secret: SECRET_16 }, "zuchiangmai.com");
  expect(crossOriginByHandle).toBe(`https://city.example/join/zuchiangmai.com#${TOKEN_22}`);
  expect(readInvitation(crossOriginByHandle)).toEqual({ city: "zuchiangmai.com", cid: "", secret: SECRET_16 });
});

test("legacy <cid>.<64-hex> links, paths, QR texts and pasted codes remain 100% backward-compatible", () => {
  const legacyUrl = `https://city.example/join/${encodeURIComponent(CITY)}#${LEGACY_CODE}`;
  expect(readInvitation(legacyUrl)).toEqual(LEGACY_WANT);
  expect(readInvitation(`/join/${encodeURIComponent(CITY)}#${LEGACY_CODE}`)).toEqual(LEGACY_WANT);
  expect(readInvitation(`https://other.example/join/${CITY}/#${LEGACY_CODE}`)).toEqual(LEGACY_WANT);
  expect(readInvitation(`/passport/join/${encodeURIComponent(CITY)}#${LEGACY_CODE}`)).toEqual(LEGACY_WANT);
  expect(readInvitation(`${legacyUrl}\n`)).toEqual(LEGACY_WANT);
  expect(readInvitation(` ${LEGACY_CODE} `, CITY)).toEqual(LEGACY_WANT);
  expect(readInvitation(LEGACY_CODE)).toEqual({ why: "broken" });
  expect(readInvitation(`${CID}.${SECRET_32.toUpperCase()}`, CITY)).toEqual(LEGACY_WANT);
  expect(readInvitation(`/passport/join/Zuchiangmai.com/#${LEGACY_CODE}`)).toEqual({
    city: "zuchiangmai.com",
    cid: CID,
    secret: SECRET_32,
  });
});

test("V0.2 links are refused with an upgrade hint; normal /@handle profiles and lowercase HTML anchors are ignored", () => {
  const seed = "z".repeat(40);
  expect(readInvitation(`https://sibian.example/join/0123456789abcdef#${seed}`)).toEqual({ why: "old" });
  expect(readInvitation(`https://sibian.example/passport/join/0123456789abcdef#${seed}`)).toEqual({ why: "old" });
  expect(whyNot("old")).toContain("旧版的邀请链接");
  expect(readInvitation(`/join/${encodeURIComponent(CITY)}`)).toEqual({ why: "broken" });
  expect(readInvitation(`/join`, CITY)).toEqual({ why: "broken" });
  expect(readInvitation(`/join/${encodeURIComponent(CITY)}#${CID}.abc`)).toEqual({ why: "broken" });
  expect(readInvitation(`/join/${encodeURIComponent(CITY)}#notacid.${SECRET_32}`)).toEqual({ why: "broken" });
  for (const text of [
    "",
    "hello",
    "https://city.example/events/x",
    "https://zuchiangmai.com/@ray",
    "/@ray#about",
    "/@ray#my-section-heading-one",
    "pol:meet:{}",
    "os:ticket:abc",
  ]) {
    expect(readInvitation(text, CITY)).toEqual({ why: "kind" });
  }
});
