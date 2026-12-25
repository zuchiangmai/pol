import type { CityView } from "@pol/contract/city";
import type { HeldRecord } from "@pol/contract/records";
import { expect, it } from "vitest";
import { eventsWithRecap } from "../src/editorial.ts";
import type { AgentHostService } from "../src/index.ts";
import { ALICE, BOB, CITY, openCity } from "./support.ts";

const HOST = "did:zu:alice";
const RESIDENT = "did:zu:bob";
const file = { cid: "bafy-file", type: "application/pdf", size: 100 };
let at = 1_000;

function record(type: string, by: string, key: string, body: Record<string, unknown>): HeldRecord {
  return { cid: { toString: () => `cid-${key}` }, header: { type, by, key, at: at++, to: CITY }, body } as unknown as HeldRecord;
}

const article = (key: string, body: Record<string, unknown>, by = RESIDENT) =>
  record("arc/article", by, key, { lang: "en", file: "bafy-article", size: 120, ...body });

it("finds the events whose recap people can read, through the event, its slides or its recording", () => {
  const view: CityView = {
    did: CITY,
    label: "",
    me: undefined,
    residents: [RESIDENT],
    holders: { coordinator: [], curator: [], inviter: [] },
    roles: [],
    resident: false,
    terms: [],
    loaded: true,
  };
  const held = [
    record("arc/deck", HOST, "slides", { title: "Slides", pages: 1, files: [file], event: `${HOST}~by-slides` }),
    record("tape/take", HOST, "take", { title: "Recording", event: `${HOST}~by-recording` }),
    record("arc/deck", HOST, "taped", { title: "Slides", pages: 1, files: [file], take: `${HOST}~take` }),
    article("one", { event: `${HOST}~by-event`, title: "One" }),
    article("two", { deck: `${HOST}~slides` }),
    article("three", { deck: `${HOST}~taped` }),
    article("private", { event: `${HOST}~private`, title: "Private", private: true }),
    article("essay", { event: `${HOST}~essay`, title: "Essay", kind: "article" }),
    article("stranger", { event: `${HOST}~stranger`, title: "Not a resident" }, "did:zu:carol"),
    article("host", { event: `${HOST}~by-host`, title: "By its host" }, HOST),
  ];
  expect([...eventsWithRecap(held, view)].sort()).toEqual(
    ["by-event", "by-host", "by-recording", "by-slides"].map((key) => `${HOST}~${key}`),
  );
});

it("tells the board where each event stands: waiting, paused, withdrawn, or published as soon as the recap is there", async () => {
  const city = await openCity();
  const { assigningEditor: editor } = city.ctx.get("agent") as AgentHostService;
  const [older, newer] = [
    { event: `${ALICE}~talk`, title: "Talk", href: "", replay: "waiting" as const, updatedAt: 1 },
    { event: `${ALICE}~walk`, title: "Walk", href: "/archive/b/x", replay: "ready" as const, updatedAt: 2 },
  ];
  const week = 7 * 86_400_000;
  const status = () =>
    editor
      .progress(CITY, ALICE, week + 5, (since) => (since === 5 ? [older, newer] : []))
      .map(({ title, assignment }) => `${title} ${assignment}`);
  expect(status()).toEqual(["Walk waiting", "Talk waiting"]);
  let revision = 0;
  const release = editor.manage(CITY, () => revision);
  expect(status()).toEqual(["Walk paused", "Talk paused"]);
  revision = -1;
  expect(status()).toEqual(["Walk revoked", "Talk revoked"]);
  await city.put(BOB, "arc/article", "recap", { event: older.event, title: "The talk", lang: "en", file: "bafy-article", size: 120 });
  expect(status()).toEqual(["Walk revoked", "Talk published"]);
  release();
  expect(status()).toEqual(["Walk waiting", "Talk published"]);
  expect(editor.progress(CITY, ALICE, week + 5, () => [older])).toEqual([{ ...older, owner: "", canOpen: false, assignment: "published" }]);
});
