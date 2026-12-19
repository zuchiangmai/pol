import { describe, expect, it } from "vitest";
import {
  CreatorCredits,
  CreatorList,
  classifyCreatorRole,
  creatorMatches,
  normalizeCreatorRoleLabel,
  normalizeLegacyCompilerRole,
  resolvedCreators,
} from "../src/kinds/creator.ts";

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
  it("normalizes Speaker, Editor, and Author roles including legacy compiler labels while preserving custom roles", () => {
    expect(classifyCreatorRole(undefined)).toBe("author");
    expect(classifyCreatorRole(undefined, "speaker")).toBe("speaker");
    expect(classifyCreatorRole("Speaker")).toBe("speaker");
    expect(classifyCreatorRole("主讲人")).toBe("speaker");
    expect(classifyCreatorRole("Compiler")).toBe("editor");
    expect(classifyCreatorRole("compiled by")).toBe("editor");
    expect(classifyCreatorRole("Editor")).toBe("editor");
    expect(classifyCreatorRole("整理")).toBe("editor");
    expect(classifyCreatorRole("Author")).toBe("author");
    expect(classifyCreatorRole("撰文")).toBe("author");
    expect(classifyCreatorRole("Photographer")).toBe("other");

    expect(normalizeCreatorRoleLabel("compiler")).toBe("Editor");
    expect(normalizeCreatorRoleLabel("Compiled by")).toBe("Editor");
    expect(normalizeCreatorRoleLabel("整理")).toBe("Editor");
    expect(normalizeCreatorRoleLabel("主讲")).toBe("Speaker");
    expect(normalizeCreatorRoleLabel("Writer")).toBe("Author");
    expect(normalizeCreatorRoleLabel("Photographer")).toBe("Photographer");
    expect(normalizeCreatorRoleLabel(undefined, "editor")).toBe("Editor");
    expect(normalizeCreatorRoleLabel(undefined)).toBeUndefined();

    expect(normalizeLegacyCompilerRole("Compiler")).toBe("Editor");
    expect(normalizeLegacyCompilerRole("compiled by")).toBe("Editor");
    expect(normalizeLegacyCompilerRole("整理")).toBe("整理");
    expect(normalizeLegacyCompilerRole("Photographer")).toBe("Photographer");
  });
});
