import { describe, expect, it } from "vitest";
import { creatorMatches } from "../src/kinds/creator.ts";

describe("creator attribution", () => {
  it("matches the subject and every creator through the same city", () => {
    const seat = "did:seat:bafyreiaukcick4csgzcof2dkniykspgpkjct43bn2grkhwlxas7z5rguvq";
    const did = "did:web:speaker.example";
    const city = { seatDids: { [seat]: did } };
    expect(creatorMatches([{ did: seat }], did, city)).toBe(true);
    expect(creatorMatches([{ did }], seat, city)).toBe(true);
    expect(creatorMatches([{ did: seat }], did, {})).toBe(false);
    expect(creatorMatches([{ name: did }], did, city)).toBe(false);
  });
});
