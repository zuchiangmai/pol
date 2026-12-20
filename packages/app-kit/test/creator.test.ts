import { describe, expect, it } from "vitest";
import {
  ArchiveChannels,
  archiveCreatorKey,
  archiveCreditsOf,
  archiveCreditUpdates,
  DeckArticles,
  DeckMaterials,
  FileMaterials,
  Materials,
} from "../src/kinds/archive.ts";
import {
  AgentList,
  CreatorCredits,
  CreatorList,
  classifyCreatorRole,
  creatorMatches,
  normalizeCreatorRoleLabel,
  normalizeLegacyCompilerRole,
  pruneAgentCollaborators,
  resolvedCreators,
} from "../src/kinds/creator.ts";
import { CreatorReading } from "../src/kinds/creator-catalogue.ts";
import { PostNotes } from "../src/kinds/post.ts";

describe("creator attribution", () => {
  const did = "did:web:credit.example";
  const seat = "did:seat:bafyreiaukcick4csgzcof2dkniykspgpkjct43bn2grkhwlxas7z5rguvq";
  const city = "did:web:city.example";
  const draft = { name: "Recap Agent", roleName: "Drafting", model: "example/writer-3.2", operator: { did: city } };
  it("preserves direct model use, multiple contributions and exact stand-in collaboration links", () => {
    const original = {
      creator: [{ name: "Alice", did }],
      contributor: [{ did: seat, roleName: "Editor" }],
      agent: [
        { ...draft, with: [seat, did] },
        { ...draft, model: "example/writer-3.3", with: [did] },
        { model: "example/search", roleName: "Research", with: [did] },
      ],
    };
    expect(archiveCreditsOf({ ...original, title: "Talk" })).toEqual(original);
    expect(CreatorCredits.is({ contributor: [{ did: seat }], agent: [{ ...draft, with: [did] }] })).toBe(false);
    const revised = pruneAgentCollaborators({ agent: [...original.agent, { ...draft, with: [seat] }], creator: [{ did }] });
    expect(revised.agent?.[0]?.with).toEqual([did]);
    expect(revised.agent?.at(-1)).toEqual(draft);
    expect(pruneAgentCollaborators({ agent: revised.agent ?? [] }).agent).toHaveLength(3);
    expect(original.agent[0]?.with).toEqual([seat, did]);
    const panel = {
      id: "zu://did:web:city.example/ev/event/panel",
      type: "Event",
      name: "Panel",
      agent: [{ ...draft, with: [seat, did] }],
    };
    expect(CreatorReading.is({ ...panel, performer: [{ did: seat }], organizer: [{ did }] })).toBe(true);
    expect(CreatorReading.is({ ...panel, performer: [{ did: seat }] })).toBe(false);
    expect(CreatorReading.is({ ...panel, performer: [{ did: seat }], translator: [{ did }] })).toBe(false);
    const translation = { translator: [{ did }], agent: [{ model: "example/polyglot-2", roleName: "Translation", with: [did] }] };
    expect(archiveCreditsOf(translation)).toEqual(translation);
    expect(ArchiveChannels.fits({ ...translation, title: "Reader" })).toBe(false);
  });
  it("validates agent fields, identities, duplicates and public URLs", () => {
    for (const agent of [
      [],
      null,
      [null],
      draft,
      [{ name: "Assistant" }],
      [{ roleName: "Drafting" }],
      [{ ...draft, name: " " }],
      [{ ...draft, roleName: "" }],
      [{ ...draft, model: ["m"] }],
      [{ ...draft, operator: {} }],
      [{ ...draft, operator: { did: "did:key:secret" } }],
      [{ ...draft, operator: { did, roleName: "Author" } }],
      [{ ...draft, url: "https://@city.example/agent" }],
      [{ ...draft, operator: { name: "A", url: "javascript:alert(1)" } }],
      [{ ...draft, with: did }],
      [{ ...draft, with: [] }],
      [{ ...draft, with: [did, did] }],
      [{ ...draft, job: "internal" }],
      [
        { ...draft, operator: { did, name: "A" } },
        { operator: { name: "A", did }, roleName: draft.roleName, name: draft.name, model: draft.model },
      ],
    ])
      expect(AgentList.is(agent)).toBe(false);
    expect(CreatorCredits.is({ agent: [{ ...draft, with: [city] }] })).toBe(false);
    expect(CreatorCredits.is({ contributor: [{ did: city }], agent: [{ ...draft, with: [city] }] })).toBe(true);
  });
  it("rejects orphan collaborators at every material and post record boundary", () => {
    const file = { cid: "doc", type: "application/pdf", name: "Notes", size: 20 };
    const body = { agent: [{ ...draft, with: [did] }], title: "Notes", file, files: [file], pages: 1, segments: ["Hi"] };
    for (const [type, sample] of [
      [ArchiveChannels, body],
      [Materials, { ...body, kind: "note" }],
      [FileMaterials, { ...body, kind: "file" }],
      [DeckMaterials, body],
      [DeckArticles, { ...body, lang: "en", file: "doc", size: 20 }],
      [PostNotes, body],
    ] as const) {
      expect(type.fits(sample), type.type).toBe(false);
      expect(type.fits({ ...sample, contributor: [{ did }] }), type.type).toBe(true);
    }
  });
  it("limits event host credit fills to the primary byline while retaining existing contributions", () => {
    const original = { agent: [draft] };
    const creator = [{ did }];
    const row = { at: 2, by: did, pending: false, key: archiveCreatorKey("item"), cid: "host", to: city, body: { credits: { creator } } };
    const spoof = { ...row, at: 1, body: { credits: { creator, contributor: [{ did }], agent: [{ ...draft, model: "replacement" }] } } };
    const fill = { original, hosts: [did] };
    expect(archiveCreditUpdates([spoof])("item", () => false, undefined, fill)).toBeUndefined();
    expect(archiveCreditUpdates([row, spoof])("item", () => false, undefined, fill)?.credits).toEqual({ creator, ...original });
  });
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
