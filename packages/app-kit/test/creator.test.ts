import { describe, expect, it } from "vitest";
import { CreatorCredits, CreatorList, creatorMatches, resolvedCreators } from "../src/kinds/creator.ts";

describe("creator attribution", () => {
  const did = "did:web:credit.example";
  const seat = "did:seat:bafyreiaukcick4csgzcof2dkniykspgpkjct43bn2grkhwlxas7z5rguvq";
  it("accepts external names and valid stand-ins but never treats text or a URL as a city identity", () => {
    const people = [
      { name: "A", type: "Organization", roleName: "Studio", url: "https://credit.example/one" },
      { did: seat, name: "A" },
      { did, roleName: "Author" },
      { name: "A" },
    ];
    expect(CreatorCredits.is({ creator: people, creditText: "Photos by B" })).toBe(true);
    expect(CreatorCredits.is({ creditText: "Recorded by C" })).toBe(true);
    expect(creatorMatches([{ name: "A", url: "https://credit.example/one" }], did, {})).toBe(false);
    const credited = [{ name: "A" }, { did: seat }, { did, name: "A" }, { name: "A", url: "https://other.example" }];
    expect(resolvedCreators(credited, { seatDids: { [seat]: did } })).toEqual([
      { name: "A" },
      { did, name: seat },
      { name: "A", url: "https://other.example" },
    ]);
    expect(credited[1]).toEqual({ did: seat });
  });
  it("enforces Creator entry fields, list uniqueness and public URLs", () => {
    for (const list of [
      [],
      null,
      "A",
      [null],
      [{}],
      [{ name: " " }],
      [{ roleName: "Editor" }],
      [{ did: "did:seat:xyz" }],
      [{ did: "did:zu:short" }],
      [{ did: "did:key:guest" }],
      [
        { did, name: "A" },
        { name: "A", did },
      ],
      [{ name: "A", owner: true }],
      [{ name: "Studio", type: "Group" }],
      [{ did, url: "https://@credit.example" }],
      [{ did, url: "https://name:password@credit.example" }],
      [{ did, url: "data:text/plain,work" }],
      Array.from({ length: 51 }, (_, n) => ({ name: String(n) })),
    ])
      expect(CreatorList.is(list)).toBe(false);
  });
  it("matches the subject and every creator through the same city", () => {
    const city = { seatDids: { [seat]: did } };
    expect(creatorMatches([{ did: seat }], did, city)).toBe(true);
    expect(creatorMatches([{ did }], seat, city)).toBe(true);
    expect(creatorMatches([{ did: seat }], did, {})).toBe(false);
    expect(creatorMatches([{ name: did }], did, city)).toBe(false);
  });
});
