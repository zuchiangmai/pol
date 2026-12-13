import { checkUnit, claimCode, SEAT_CLAIM_TYPE, seatDid, seatInviteKey, seatLock, unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { INVITE_TYPE, sha256 } from "@pol/zu";
import { expect, test } from "vitest";
import * as echo from "../src/index.ts";
import type { EchoModel } from "../src/model.ts";
import { echoUnit } from "../src/units.ts";

const me = "did:web:desk.example";
const author = "did:web:author.example";
const city = "did:web:city.example";
const now = 1_700_000_000_000;

test("a creator watch matches explicit credits across seat claims and keeps account ownership separate", async () => {
  const dev = start(echo, { me, city, roles: ["coordinator"], residents: [me, author], now, offline: true });
  try {
    const model = dev.model<EchoModel>("echo");
    const secret = new Uint8Array(32).fill(9);
    dev.seed(me, {
      type: INVITE_TYPE,
      key: seatInviteKey("speaker"),
      to: city,
      at: now,
      body: { hash: sha256(secret), seat: seatLock(secret), until: now + 80_000 },
    });
    const key = String(dev.records(INVITE_TYPE)[0]?.cid);
    const seat = seatDid(key);
    await dev.settle();
    const { id } = await unwrapOutcome(
      model.commands.saveWatch.run({ kind: "creator", title: "Speaker", did: seat, handles: [], terms: ["session"] }),
    );
    const add = (publisher: string, key: string, credited?: string) =>
      dev.seed(publisher, {
        type: "post/note",
        key,
        to: city,
        at: now,
        body: {
          segments: [key],
          receipts: [{ platform: "x", id: key, url: `https://post.example/${key}`, handle: "publisher" }],
          ...(credited ? { creator: [{ did: credited }] } : {}),
        },
      });
    add(me, "before", seat);
    add(me, "personal", seat);
    add("did:web:unknown.example", "outside", seat);
    dev.seed(me, { type: "arc/mark", key: `${me}~post-personal`, to: city, at: now + 1, body: { to: "mine" } });
    const waiting = dev.records("post/note").find((record) => record.header.key === "before");
    if (!waiting) throw new Error("Missing receipt");
    const pending = checkUnit(echoUnit(city), [{ ...waiting, pending: true }]);
    expect(pending.visiblePosts(dev.ctx.city.now(), [])).toEqual([]);
    add(me, "after", author);
    add(author, "unattributed");
    add(author, "publishedForOthers", me);
    await dev.settle();
    const read = () => {
      const view = model.sources.echo.getSnapshot().watchReports.get(id);
      if (view?.kind !== "creator") throw new Error("Missing creator watch");
      return view;
    };
    expect(read().ownPosts.map((p) => p.quote)).toEqual(["before"]);
    dev.seed(author, { type: SEAT_CLAIM_TYPE, key, to: city, at: now + 1000, body: { code: claimCode(secret) } });
    await dev.settle();
    expect(read().did).toBe(author);
    expect(
      read()
        .ownPosts.map((p) => p.quote)
        .sort(),
    ).toEqual(["after", "before"]);
    expect(read().ownPosts.every((p) => p.by === me && p.author === "publisher")).toBe(true);
    expect(read().outward).toMatchObject({ ownMentions: 2, mentions: 0, authors: 0 });
    expect(read().platformStats).toEqual([]);
    expect(read().dailyDual).toMatchObject([{ ownCount: 2, externalCount: 0 }]);
    expect(read().handles).toEqual([]);
    expect(model.sources.echo.getSnapshot().accounts).toEqual([]);
    const ledger = async (target: string, role: "own" | "ext" | "all") => unwrapOutcome(model.commands.ledger.run({ target, role }));
    expect((await ledger(id, "own")).total).toBe(2);
    expect((await ledger(id, "ext")).total).toBe(0);
    await unwrapOutcome(model.commands.addLink.run({ target: id, url: "https://news.example/response", role: "person" }));
    await dev.settle();
    expect(read().outward).toMatchObject({ ownMentions: 2, mentions: 1, authors: 1 });
    expect(read().externalPosts).toHaveLength(1);
    expect(read().platformStats).toMatchObject([{ count: 1 }]);
    expect((await ledger(id, "ext")).total).toBe(1);
    const account = await unwrapOutcome(
      model.commands.saveWatch.run({
        kind: "creator",
        title: "Speaker and account",
        did: author,
        handles: [{ pf: "x", handle: "publisher" }],
        terms: ["session"],
      }),
    );
    await dev.settle();
    const tracked = model.sources.echo.getSnapshot().watchReports.get(account.id);
    if (tracked?.kind !== "creator") throw new Error("Missing account watch");
    expect(tracked.dailyDual).toMatchObject([{ ownCount: 2, externalCount: 0 }]);
    expect(tracked.outward).toMatchObject({ ownMentions: 2, mentions: 0, authors: 0 });
    expect((await ledger(account.id, "own")).total).toBe(2);
    expect((await ledger(account.id, "ext")).total).toBe(0);
    expect((await ledger(account.id, "all")).items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ post: { ref: `${me}~before`, credited: true } }),
        expect.objectContaining({ post: { ref: `${author}~unattributed`, credited: false } }),
        expect.objectContaining({ post: { ref: `${author}~publishedForOthers`, credited: false } }),
      ]),
    );
    dev.seed(me, { type: "post/note", key: "before", to: city, at: now + 2000, body: { segments: ["before"], receipts: [] } });
    await dev.settle();
    expect(read().ownPosts.map((p) => p.quote)).toEqual(["after"]);
    const mention = read().ownPosts[0];
    if (!mention) throw new Error("Expected the published post.");
    await unwrapOutcome(model.commands.keep.run({ target: id, keys: [mention.key] }));
    await dev.settle();
    const link = dev.records("arc/item")[0]?.body;
    expect(link).toMatchObject({ from: [`${me}~after`], kind: "link" });
    expect(link).not.toHaveProperty("creator");
    expect(link).not.toHaveProperty("sharer");
    dev.seed(me, { type: "arc/hide", key: `${me}~post-after`, to: city, at: now + 3000, body: {} });
    await dev.settle();
    expect(read().ownPosts).toEqual([]);
  } finally {
    dev.dispose();
  }
});

test("a recap credits its declared authors and never infers the watched person or publisher", async () => {
  const dev = start(echo, { me, city, roles: ["coordinator"], residents: [me, author], now, offline: true });
  try {
    const model = dev.model<EchoModel>("echo");
    await dev.settle();
    const { id } = await unwrapOutcome(
      model.commands.saveWatch.run({ kind: "creator", title: "Speaker", did: author, handles: [], terms: ["session"] }),
    );
    const creator = [{ name: "Reporter" }];
    const creditText = "Published by the event team.";
    const from = [`${me}~report`];
    await unwrapOutcome(model.commands.saveNote.run({ target: id, text: "Review", creator, creditText, from }));
    await dev.settle();
    expect(model.sources.echo.getSnapshot().watchReports.get(id)?.noteCredits).toEqual({ creator, creditText, from });
    expect(dev.records("arc/item")).toHaveLength(0);
    await unwrapOutcome(model.commands.publishNote.run({ target: id, text: "Review", creator, creditText, from }));
    await dev.settle();
    expect(dev.records("arc/item")[0]?.body).toMatchObject({ creator, creditText, from });
    dev.tick(1000);
    await unwrapOutcome(model.commands.publishNote.run({ target: id, text: "Follow-up" }));
    await dev.settle();
    const uncredited = dev.records("arc/item").find((r) => r.body?.text === "Follow-up");
    expect(uncredited?.body).toBeDefined();
    expect(uncredited?.body).not.toHaveProperty("creator");
  } finally {
    dev.dispose();
  }
});
