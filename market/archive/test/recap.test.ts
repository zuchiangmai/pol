import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as archive from "../src/index.ts";
import { buildRecapCreators } from "../src/recap.ts";

const now = 1_000_000;

test("Recap credits come from speakers, never from signing or editing alone", () => {
  const cityDid = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
  const speaker = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
  const device = start(archive, {
    city: cityDid,
    label: "ZuChiangMai",
    me: cityDid,
    residents: [speaker],
    roles: ["coordinator"],
    now,
    offline: true,
    hangHost: true,
  });
  try {
    const view = device.ctx.city.now();
    expect(buildRecapCreators({ view, deckCreators: [{ did: cityDid, roleName: "Speaker" }] })).toEqual([]);
    const creators = buildRecapCreators({
      view,
      explicitSpeakers: ["Speaker One"],
    });
    expect(creators).toEqual([{ name: "Speaker One", roleName: "Speaker" }]);
    expect(buildRecapCreators({ view, deckCreators: [{ did: speaker, roleName: "Editor" }] })).toEqual([]);
    expect(
      buildRecapCreators({
        view,
        deckCreators: [{ name: "Writer", roleName: "Author" }, { name: "Unknown" }],
        explicitSpeakers: ["Speaker One", "Speaker Two"],
      }),
    ).toEqual([
      { name: "Speaker One", roleName: "Speaker" },
      { name: "Speaker Two", roleName: "Speaker" },
    ]);
    expect(buildRecapCreators({ view, deckCreators: [{ did: speaker, roleName: "Speaker" }] })).toEqual([
      { did: speaker, roleName: "Speaker" },
    ]);
    const speakerTwo = "did:zu:cccccccccccccccccccccccc";
    const panelEvent = {
      ref: `${cityDid}~panel`,
      host: cityDid,
      hosts: [cityDid],
      key: "panel",
      at: now,
      standing: "on" as const,
      why: undefined,
      joined: [],
      seen: [],
      body: {
        title: "Panel",
        start: now,
        end: now + 1000,
        place: "Hall",
        about: "",
        agenda: [
          { at: now, title: "Part 1", who: "Dr. Lin", by: speaker },
          { at: now + 100, title: "Part 2", who: "Prof. Mei", by: speakerTwo },
        ],
      },
    };
    expect(buildRecapCreators({ view, event: panelEvent, explicitSpeakers: ["Dr. Lin"] })).toEqual([
      { did: speaker, name: "Dr. Lin", roleName: "Speaker" },
      { did: speakerTwo, name: "Prof. Mei", roleName: "Speaker" },
    ]);
    expect(buildRecapCreators({ view, event: panelEvent })).toEqual([
      { did: speaker, name: "Dr. Lin", roleName: "Speaker" },
      { did: speakerTwo, name: "Prof. Mei", roleName: "Speaker" },
    ]);
  } finally {
    device.dispose();
  }
});
