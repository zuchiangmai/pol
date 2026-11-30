import { checkUnit } from "@pol/app-kit";
import { Cid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { echoUnit } from "../src/units.ts";

const CITY = "did:zu:city";
const ALICE = "did:zu:alice";

const rec = (n: number, type: string, key: string, body: ValueMap, to = CITY) => {
  const cid = Cid.parse(`bafyrei${"a".repeat(50)}${String.fromCharCode(97 + n)}a`);
  return {
    cid,
    header: {
      $type: "record" as const,
      v: 1 as const,
      by: ALICE,
      to,
      type,
      key,
      at: 1000 + n,
      prev: [],
      body: cid,
      pub: "",
      sig: new Uint8Array(),
    },
    body,
  };
};

test("echoUnit is order-invariant across echo/* and cross-app backlink records, and ignores unrelated records", () => {
  const unit = echoUnit(CITY);
  const evRef = `${ALICE}~e1`;
  const res = checkUnit(
    unit,
    [
      rec(1, "ev/event", "e1", { title: "Forum", start: 2000, end: 3000, place: "Hall", about: "" }),
      rec(2, "echo/seed", evRef, { cat: "工作坊", tags: ["Forum"], accounts: ["alice"] }),
      rec(3, "echo/mention", "bsky:alice_1", {
        of: evRef,
        url: "https://bsky.app/profile/alice/post/1",
        pf: "bsky",
        via: "hand",
        snaps: [{ at: 2500, n: [["like", 5]] }],
      }),
      rec(4, "echo/judge", `${evRef}~bsky:alice_1`, { v: "y", role: "person" }),
      rec(5, "live/say", "s1", { event: evRef, text: "How does local-first sync work?" }),
      rec(6, "site/page", "notes", { title: "Forum Notes", text: `See /events/${evRef} for context` }),
      rec(7, "post/note", "p1", {
        text: "Cross-posted recap",
        event: evRef,
        receipts: [{ platform: "x", url: "https://x.com/alice/status/1234567890" }],
      }),
      rec(8, "echo/watch", "w-sandbox", {
        kind: "event",
        title: "Sandbox × 项飙",
        start: 2000,
        terms: ["Sandbox 项飙"],
        exclude: ["docker"],
      }),
      rec(9, "echo/watch", "w-creator", {
        kind: "creator",
        title: "ZuChiangMai",
        did: ALICE,
        handles: [{ pf: "x", handle: "zuchiangmai" }],
        terms: ["ZuChiangMai"],
      }),
      rec(10, "echo/draft", `${ALICE}~w-sandbox`, {
        steps: [{ id: "s1", date: "11.24", title: "现场对话首发" }],
        viewpoints: [{ id: "vp1", stance: "support", title: "共担具体麻烦" }],
      }),
    ],
    [rec(11, "other/type", "x", { ok: true }), rec(12, "echo/seed", "y", { cat: "z" }, "did:zu:other")],
  );
  expect(res.events).toHaveLength(1);
  expect(res.seeds).toHaveLength(1);
  expect(res.watches).toHaveLength(2);
  expect(res.drafts).toHaveLength(1);
  expect(res.mentions).toHaveLength(1);
  expect(res.judges).toHaveLength(1);
  expect(res.liveSays).toHaveLength(1);
  expect(res.sitePages).toHaveLength(1);
  expect(res.postNotes).toHaveLength(1);
});
