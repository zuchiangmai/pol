import { claimCode, SEAT_CLAIM_TYPE, seatDid, seatInviteKey, seatLock, unwrapOutcome } from "@pol/app-kit";
import { start, type TestDevice } from "@pol/app-kit/testing";
import { INVITE_TYPE, sha256 } from "@pol/zu";
import { expect, test } from "vitest";
import { idOf } from "../market/archive/src/fold.ts";
import * as archive from "../market/archive/src/index.ts";
import type { ArchiveModel } from "../market/archive/src/model.ts";
import type { EchoModel } from "../market/echo/src/model.ts";
import { startEchoHost } from "../market/echo/test/host-harness.ts";
import * as events from "../market/events/src/index.ts";
import type { EventsModel } from "../market/events/src/model.ts";
import * as garden from "../market/garden/src/index.ts";
import type { GardenModel } from "../market/garden/src/model.ts";
import * as post from "../market/post/src/index.ts";
import type { PostModel } from "../market/post/src/model.ts";

const city = "did:web:city.example";
const desk = "did:web:desk.example";
const guest = "did:web:guest.example";
const editor = "did:web:editor.example";
const now = 1_800_000_000_000;

async function deliver(source: TestDevice, type: string, targets: TestDevice[]) {
  const record = source.records(type).at(-1);
  if (!record?.body || record.header.to !== city) throw new Error(`Missing city record for ${type}`);
  const { by, key, at } = record.header;
  for (const target of targets) {
    target.seed(by, { to: city, type, key, at: Number(at), body: record.body });
    await target.settle();
  }
  return `${by}~${key}`;
}

test("a published note links the speaker, the source and its actual writer across five independent apps", async () => {
  const options = { me: desk, city, now, residents: [desk, editor], roles: ["coordinator"] } as const;
  const calendar = start(events, options);
  const library = start(archive, options);
  const studio = start(post, options);
  const monitor = startEchoHost(options);
  monitor.office("coordinator", [desk]);
  const profile = start(garden, { ...options, hangHost: true, offline: true });
  const devices = [calendar, library, studio, monitor, profile];
  try {
    const secret = new Uint8Array(32).fill(7);
    for (const device of devices) {
      device.seed(desk, {
        type: INVITE_TYPE,
        key: seatInviteKey("reader"),
        to: city,
        at: now - 60_000,
        body: { hash: sha256(secret), seat: seatLock(secret), until: now + 86_400_000 },
      });
      await device.settle();
    }
    const key = String(calendar.records(INVITE_TYPE)[0]?.cid);
    const seat = seatDid(key);
    const ev = calendar.model<EventsModel>("events").commands;
    const arc = library.model<ArchiveModel>("archive").commands;
    const publish = studio.model<PostModel>("post").commands;
    const reporting = monitor.model<EchoModel>("echo");
    const read = profile.model<GardenModel>("garden").commands;
    const credits = (target: string) => unwrapOutcome(read.credits.run({ target }));
    await unwrapOutcome(
      ev.create.run({
        title: "Fieldwork",
        start: now + 60_000,
        end: now + 3_600_000,
        place: "Hall",
        agenda: [{ at: now + 60_000, title: "Session", who: "Reader", by: "@reader" }],
      }),
    );
    const event = await deliver(calendar, "ev/event", [library, studio, profile, monitor]);
    const material = await unwrapOutcome(
      arc.addItem.run({
        channel: "Fieldwork",
        kind: "text",
        title: "Field notes",
        body: "Notes from the session",
        creator: [{ did: seat, name: "Reader" }],
        creditText: "Uploaded by the events desk",
      }),
    );
    const block = await deliver(library, "arc/item", [studio, profile]);
    const { id } = await unwrapOutcome(publish.create.run({ text: "Read the notes", creator: [{ did: editor }] }));
    await unwrapOutcome(publish.update.run({ id, event, from: [block] }));
    const { noteKey } = await unwrapOutcome(
      publish.upsertReceipt.run({
        draftId: id,
        platform: "x",
        url: "https://x.com/fieldwork_desk/status/100000001",
        handle: "fieldwork_desk",
        archiveDraft: true,
      }),
    );
    await deliver(studio, "post/note", [library, monitor, profile]);
    const { id: watch } = await unwrapOutcome(
      reporting.commands.saveWatch.run({
        kind: "creator",
        title: "Fieldwork Desk",
        roleLabel: "Organization",
        handles: [{ pf: "x", handle: "fieldwork_desk" }],
        terms: ["session"],
      }),
    );
    await monitor.syncHost();
    const ownPosts = () => {
      const result = reporting.sources.echo.getSnapshot().watchReports.get(watch);
      if (result?.kind !== "creator") throw new Error("Missing creator report");
      return result.ownPosts;
    };
    const before = await credits("@reader");
    expect(before.owner).toBe(seat);
    expect(before.items).toHaveLength(3);
    const related = await unwrapOutcome(read.credits.run({ target: seat, role: "related", limit: 1 }));
    expect(related.items).toMatchObject([{ name: "Read the notes", role: "related" }]);
    const idOfPost = `zu://${desk}/post/note/${noteKey}`;
    const { reading } = await unwrapOutcome(read.reading.run({ id: idOfPost }));
    expect(reading).toEqual({
      id: idOfPost,
      name: "Read the notes",
      type: "CreativeWork",
      creator: [{ did: editor }],
      event: expect.stringContaining("/ev/event/"),
      isBasedOn: [expect.stringContaining("/arc/item/")],
    });
    expect(await read.reading.run({ id: block })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(before.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Fieldwork", role: "performer" }),
        expect.objectContaining({ name: "Field notes", role: "creator", event: expect.stringContaining("/ev/event/") }),
        expect.objectContaining({ name: "Read the notes", role: "related", isBasedOn: [expect.stringContaining("/arc/item/")] }),
      ]),
    );
    const deskItems = (await credits(desk)).items;
    expect(deskItems).toHaveLength(2);
    expect(deskItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Fieldwork", role: "performer" }),
        expect.objectContaining({ name: "Read the notes", role: "related" }),
      ]),
    );
    expect(deskItems.some((item) => item.name === "Field notes")).toBe(false);
    expect((await credits(editor)).items).toMatchObject([{ role: "creator", kind: "post" }]);
    expect(ownPosts()).toHaveLength(1);
    for (const device of devices) {
      device.tick(2000);
      device.seed(guest, { type: SEAT_CLAIM_TYPE, key, to: city, body: { code: claimCode(secret) } });
      await device.settle();
    }
    for (const target of [guest, seat, "@reader"]) {
      const after = await credits(target);
      expect(after.owner).toBe(guest);
      expect(after.items.map((item) => item.id)).toEqual(before.items.map((item) => item.id));
    }
    expect((await unwrapOutcome(ev.list.run({ performer: guest }))).total).toBe(1);
    expect(await arc.list.run({ creator: guest })).toMatchObject({
      ok: true,
      data: { blocks: [expect.objectContaining({ id: material.id })] },
    });
    expect(library.records("arc/item")[0]?.body?.creator).toEqual([{ did: seat, name: "Reader" }]);
    await unwrapOutcome(publish.setCredits.run({ id: noteKey, creator: [{ did: guest }] }));
    await deliver(studio, "post/note", [monitor, library, profile]);
    await monitor.syncHost();
    expect(ownPosts()).toHaveLength(1);
    expect((await credits(editor)).items).toHaveLength(0);
    const posts = (await credits(guest)).items.filter((item) => item.kind === "post");
    expect(posts).toMatchObject([{ role: "creator", url: "https://x.com/fieldwork_desk/status/100000001" }]);
    expect(studio.records("post/note")).toHaveLength(1);
  } finally {
    for (const device of devices) device.dispose();
  }
});

test("citing a write-up reaches its credited author, and a correction moves only that edition's links", async () => {
  const options = { me: desk, city, now, residents: [desk, guest, editor] };
  const library = start(archive, options);
  const studio = start(post, options);
  const profile = start(garden, { ...options, hangHost: true, offline: true });
  const writer = "did:web:writer.example";
  try {
    const deck = `${desk}~slides`;
    const id = idOf(deck);
    const markdown = "# Session\n\nA complete draft.\n\n## Notes #1\n\nThe speaker's notes.";
    const arc = library.model<ArchiveModel>("archive").commands;
    const publish = studio.model<PostModel>("post").commands;
    const read = profile.model<GardenModel>("garden").commands;
    const titles = async (target: string) => (await unwrapOutcome(read.credits.run({ target }))).items.map((e) => [e.kind, e.role]).sort();
    library.seed(desk, {
      type: "arc/deck",
      key: "slides",
      to: city,
      at: now - 500,
      body: {
        title: "Session",
        pages: 2,
        files: [{ cid: "bafy-slides", type: "application/pdf", size: 400 }],
        creator: [{ did: guest }],
      },
    });
    await deliver(library, "arc/deck", [studio, profile]);
    await library.settle();
    await unwrapOutcome(arc.saveArticle.run({ id, lang: "", markdown, creator: [{ did: editor }] }));
    await deliver(library, "arc/article", [profile, studio]);
    library.tick(10);
    await unwrapOutcome(arc.saveArticle.run({ id, lang: "es", markdown, creator: [{ did: writer }] }));
    const from = await deliver(library, "arc/article", [profile, studio]);
    const draft = await unwrapOutcome(publish.create.run({ text: "About the Spanish edition", from: [from] }));
    await unwrapOutcome(
      publish.upsertReceipt.run({ draftId: draft.id, platform: "x", url: "https://social.example/edition", archiveDraft: true }),
    );
    await deliver(studio, "post/note", [profile]);
    expect(await titles(guest)).toEqual([["work", "creator"]]);
    expect(await titles(editor)).toEqual([["article", "creator"]]);
    expect(await titles(writer)).toEqual([
      ["article", "creator"],
      ["post", "related"],
    ]);
    const spanish = (await unwrapOutcome(read.credits.run({ target: writer, role: "creator" }))).items[0];
    expect(spanish?.href).toContain("?article=es");
    expect(spanish?.id).toBe(`zu://${desk}/arc/article/${from.split("~")[1]}`);
    library.tick(10);
    await unwrapOutcome(arc.setCredits.run({ id, articleLanguage: "es", creator: [{ did: editor }] }));
    await deliver(library, "arc/sharer", [profile]);
    expect(await titles(editor)).toEqual([
      ["article", "creator"],
      ["article", "creator"],
      ["post", "related"],
    ]);
    expect(await titles(guest)).toEqual([["work", "creator"]]);
    expect(await read.credits.run({ target: writer })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await titles(desk)).toEqual([]);
  } finally {
    for (const d of [library, studio, profile]) d.dispose();
  }
});
