import { unwrapOutcome } from "@pol/app-kit";
import { expect, test } from "vitest";
import type { EchoModel } from "../src/model.ts";
import { startEchoHost } from "./host-harness.ts";

const me = "did:web:desk.example";
const author = "did:web:author.example";
const city = "did:web:city.example";
const now = 1_700_000_000_000;

test("an organization entity tracks bound handle post receipts, excludes private or hidden posts, and keeps archive credits clean", async () => {
  const dev = startEchoHost({ me, city, roles: ["coordinator"], residents: [me, author], now });
  try {
    dev.office("coordinator", [me]);
    const model = dev.model<EchoModel>("echo");
    await dev.syncHost();
    const { id } = await unwrapOutcome(
      model.commands.saveWatch.run({
        kind: "creator",
        title: "Publisher Guild",
        roleLabel: "Organization",
        handles: [{ pf: "x", handle: "publisher" }],
        terms: ["session"],
      }),
    );
    const add = (publisher: string, key: string, handle = "publisher", credited?: string) =>
      dev.seed(publisher, {
        type: "post/note",
        key,
        to: city,
        at: now,
        body: {
          segments: [key],
          receipts: [{ platform: "x", id: key, url: `https://x.com/${handle}/status/${key}`, handle }],
          ...(credited ? { creator: [{ did: credited }] } : {}),
        },
      });
    add(me, "101", "publisher", author);
    add(me, "102", "publisher");
    add(author, "103", "other_account");
    dev.seed(me, { type: "arc/mark", key: `${me}~post-102`, to: city, at: now + 1, body: { to: "mine" } });
    await dev.syncHost();

    const read = () => {
      const view = model.sources.echo.getSnapshot().watchReports.get(id);
      if (view?.kind !== "creator") throw new Error("Missing creator watch");
      return view;
    };
    expect(read().ownPosts.map((p) => p.quote)).toEqual(["101"]);
    expect(read().ownPosts[0]?.author).toBe("publisher");
    expect(read().outward).toMatchObject({ ownMentions: 1, mentions: 0, authors: 0 });
    expect(read().dailyDual).toMatchObject([{ ownCount: 1, externalCount: 0 }]);

    const ledger = async (target: string, role: "own" | "ext" | "all") => unwrapOutcome(model.commands.ledger.run({ target, role }));
    expect((await ledger(id, "own")).total).toBe(1);
    expect((await ledger(id, "ext")).total).toBe(0);

    await unwrapOutcome(model.commands.addLink.run({ target: id, url: "https://news.example/response", role: "person" }));
    await dev.syncHost();
    expect(read().outward).toMatchObject({ ownMentions: 1, mentions: 1, authors: 1 });
    expect(read().externalPosts).toHaveLength(1);
    expect(read().platformStats).toMatchObject([{ count: 1 }]);
    expect((await ledger(id, "ext")).total).toBe(1);

    const mention = read().ownPosts[0];
    if (!mention) throw new Error("Expected the published post.");
    await unwrapOutcome(model.commands.keep.run({ target: id, keys: [mention.key] }));
    await dev.syncHost();
    const link = dev.records("arc/item")[0]?.body;
    expect(link).toMatchObject({ from: [`${me}~101`], kind: "link" });
    expect(link).not.toHaveProperty("creator");
    expect(link).not.toHaveProperty("sharer");

    dev.seed(me, { type: "arc/hide", key: `${me}~post-101`, to: city, at: now + 3000, body: {} });
    await dev.syncHost();
    expect(read().ownPosts).toEqual([]);
  } finally {
    dev.dispose();
  }
});

test("a recap credits its declared authors and never infers the watched entity or publisher", async () => {
  const dev = startEchoHost({ me, city, roles: ["coordinator"], residents: [me, author], now });
  try {
    dev.office("coordinator", [me]);
    const model = dev.model<EchoModel>("echo");
    await dev.syncHost();
    const { id } = await unwrapOutcome(
      model.commands.saveWatch.run({
        kind: "creator",
        title: "Publisher Guild",
        roleLabel: "Organization",
        handles: [{ pf: "x", handle: "publisher" }],
        terms: ["session"],
      }),
    );
    const creator = [{ name: "Reporter" }];
    const creditText = "Published by the event team.";
    const from = [`${me}~report`];
    await unwrapOutcome(model.commands.saveNote.run({ target: id, text: "Review", creator, creditText, from }));
    await dev.syncHost();
    expect(model.sources.echo.getSnapshot().watchReports.get(id)?.noteCredits).toEqual({ creator, creditText, from });
    expect(dev.records("arc/item")).toHaveLength(0);
    await unwrapOutcome(model.commands.publishNote.run({ target: id, text: "Review", creator, creditText, from }));
    await dev.syncHost();
    expect(dev.records("arc/item")[0]?.body).toMatchObject({ creator, creditText, from });
    dev.tick(1000);
    await unwrapOutcome(model.commands.publishNote.run({ target: id, text: "Follow-up" }));
    await dev.syncHost();
    const uncredited = dev.records("arc/item").find((r) => r.body?.text === "Follow-up");
    expect(uncredited?.body).toBeDefined();
    expect(uncredited?.body).not.toHaveProperty("creator");
  } finally {
    dev.dispose();
  }
});
