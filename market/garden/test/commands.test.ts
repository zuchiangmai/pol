import {
  type ActionOutcome,
  claimCode,
  personSlug,
  SEAT_ASSIGN_TYPE,
  SEAT_CLAIM_TYPE,
  seatDid,
  seatInviteKey,
  seatLock,
  unwrapOutcome,
} from "@pol/app-kit";
import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import { INVITE_TYPE, sha256, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import * as archive from "../../archive/src/index.ts";
import type { ArchiveModel } from "../../archive/src/model.ts";
import { gardenCommands } from "../src/commands.ts";
import * as garden from "../src/index.ts";
import { htmlToManuscript, manuscriptToHtml } from "../src/manuscript-html.ts";
import type { GardenModel } from "../src/model.ts";
import { createStudioArticleDraft } from "../src/static-baker.ts";
import { writeZip } from "../src/zip-archive.ts";

const CITY = "did:zu:city";
const ME = "did:zu:ada";
const OTHER = "did:zu:bob";

test.each([SEAT_CLAIM_TYPE, SEAT_ASSIGN_TYPE])("credits follow a reserved speaker through %s without a site or a host", async (type) => {
  const desk = "did:web:desk.example";
  const speaker = "did:web:speaker.example";
  const device = start(garden, { city: CITY, me: desk, residents: [desk], roles: ["coordinator"], offline: true, hangHost: true });
  const model = device.model<GardenModel>("garden");
  const secret = new Uint8Array(32).fill(5);
  const now = device.ctx.clock.now();
  device.seed(desk, {
    type: INVITE_TYPE,
    key: seatInviteKey("speaker"),
    to: CITY,
    body: { hash: sha256(secret), seat: seatLock(secret), until: now + 86_400_000 },
  });
  const id = device.records(INVITE_TYPE)[0]?.cid.toString() ?? "";
  const standIn = seatDid(id);
  for (const key of ["first", "second"]) {
    device.seed(desk, {
      type: "ev/event",
      key,
      to: CITY,
      body: {
        title: key,
        start: now + 60_000,
        end: now + 120_000,
        place: "Hall",
        about: "",
        agenda: [{ at: now + 60_000, title: "Reading", by: standIn, who: "Speaker" }],
      },
    });
  }
  const first = await unwrapOutcome(model.commands.credits.run({ target: "@speaker", limit: 1 }));
  expect(first.owner).toBe(standIn);
  expect(first.items).toMatchObject([{ kind: "event", role: "performer" }]);
  expect(first.nextCursor).toBe(first.items[0]?.id);
  const second = await unwrapOutcome(model.commands.credits.run({ target: standIn, limit: 1, cursor: first.nextCursor ?? "" }));
  expect(second.nextCursor).toBeNull();
  expect(new Set([first.items[0]?.name, second.items[0]?.name])).toEqual(new Set(["first", "second"]));
  expect(await unwrapOutcome(model.commands.open.run({ name: "@speaker" }))).toEqual({ owner: standIn, site: null });
  expect(await unwrapOutcome(model.commands.resolve.run({ name: "@speaker" }))).toEqual({ kind: "person", id: standIn });
  expect((await unwrapOutcome(model.commands.credits.run({ target: desk }))).items.map((row) => row.name).sort()).toEqual([
    "first",
    "second",
  ]);
  expect((await model.commands.credits.run({ target: CITY })).ok).toBe(false);
  device.seed(type === SEAT_CLAIM_TYPE ? speaker : desk, {
    type,
    key: id,
    to: CITY,
    body: type === SEAT_CLAIM_TYPE ? { code: claimCode(secret) } : { did: speaker },
  });
  for (const target of ["@speaker", standIn, speaker, personSlug(standIn), personSlug(speaker)]) {
    const page = await unwrapOutcome(model.commands.credits.run({ target }));
    expect(page.owner).toBe(speaker);
    expect(page.items.map((row) => row.id)).toEqual([first.items[0]?.id, second.items[0]?.id]);
    expect(await unwrapOutcome(model.commands.open.run({ name: target }))).toEqual({ owner: speaker, site: null });
  }
  expect(await unwrapOutcome(model.commands.resolve.run({ name: "@speaker" }))).toEqual({ kind: "person", id: speaker });
  device.seed(desk, {
    type: "ev/event",
    key: "first",
    to: CITY,
    at: now + 1,
    body: { title: "first", start: now + 60_000, end: now + 120_000, place: "Hall", about: "" },
  });
  expect((await unwrapOutcome(model.commands.credits.run({ target: "@speaker" }))).items.map((row) => row.name)).toEqual(["second"]);
  device.seed(speaker, {
    type: "site/page",
    key: "home",
    to: CITY,
    body: { title: "Speaker", text: "Public page", home: true, order: 0 },
  });
  device.seed(speaker, { type: "site/index", key: "site", to: CITY, body: { kind: "garden", root: "home", pages: ["home"] } });
  expect((await unwrapOutcome(model.commands.show.run({ target: standIn }))).owner).toBe(speaker);
  expect((await unwrapOutcome(model.commands.export.run({ target: standIn, format: "markdown" }))).content).toContain("Public page");
  device.dispose();
});

test("only public works and posts resolve a guest's code, and an actual handle has priority", async () => {
  const desk = "did:web:desk.example";
  const writer = "did:web:writer.example";
  const code = personSlug(writer);
  const device = start(garden, { me: desk, city: CITY, residents: [desk], offline: true, hangHost: true });
  const c = device.model<GardenModel>("garden").commands;
  const item = `${desk}~manuscript`;
  const receipts = [{ platform: "web", id: "note", url: "https://posts.example/note" }];
  device.seed(desk, {
    type: "arc/item",
    key: "manuscript",
    to: CITY,
    body: { kind: "note", text: "Talk", title: "Manuscript", creator: [{ did: writer }], creditText: "Uploaded by Desk" },
  });
  for (const key of ["live", "draft"]) {
    device.seed(desk, {
      type: "post/note",
      key,
      to: CITY,
      body: { segments: [key], text: key, from: [item], receipts: key === "draft" ? [] : receipts },
    });
  }
  const profile = await unwrapOutcome(c.credits.run({ target: code }));
  expect(profile.items).toHaveLength(2);
  expect(profile.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "work", name: "Manuscript", role: "creator" }),
      expect.objectContaining({
        kind: "post",
        name: "live",
        role: "related",
        url: receipts[0]?.url,
        isBasedOn: [`zu://${desk}/arc/item/manuscript`],
      }),
    ]),
  );
  expect(await unwrapOutcome(c.open.run({ name: code }))).toEqual({ owner: writer, site: null });
  device.seed(desk, { type: "garden/name", key: code, to: CITY, body: {} });
  expect(await unwrapOutcome(c.credits.run({ target: code }))).toMatchObject({ owner: desk, items: [] });
  expect((await unwrapOutcome(c.credits.run({ target: writer }))).items).toHaveLength(2);
  device.seed(desk, { type: "arc/mark", key: item, to: CITY, body: { to: "hide" } });
  expect(await c.credits.run({ target: writer })).toMatchObject({ ok: false, error: { code: "not_found" } });
  device.dispose();
});

test("an edited manuscript and its translation use distinct credit lines and open the correct Archive edition", async () => {
  const desk = "did:web:desk.example";
  const writer = "did:web:writer.example";
  const translator = "did:web:language.example";
  const device = start(garden, { me: desk, city: CITY, residents: [desk, writer, translator] });
  const model = device.model<GardenModel>("garden");
  const units = device.activeUnits();
  device.seed(desk, {
    type: "arc/deck",
    key: "talk",
    to: CITY,
    body: {
      title: "Notes",
      pages: 2,
      files: [{ cid: "bafy-slides-pdf", type: "application/pdf", size: 200 }],
      sharer: { by: writer },
    },
  });
  for (const [key, lang, did] of [
    ["text", "", writer],
    ["translation", "en", translator],
  ] as const) {
    device.seed(desk, {
      type: "arc/article",
      key,
      to: CITY,
      body: { deck: `${desk}~talk`, lang, file: "bafy-article", size: 100, creator: [{ did }] },
    });
  }
  for (const [target, key, edition] of [
    [writer, "text", ""],
    [translator, "translation", "en"],
  ] as const) {
    const page = await unwrapOutcome(model.commands.credits.run({ target }));
    const id = `zu://${desk}/arc/article/${key}`;
    const { reading } = await unwrapOutcome(model.commands.reading.run({ id }));
    expect(reading).toEqual({
      id,
      type: "CreativeWork",
      name: "Notes",
      creator: [{ did: target }],
      isBasedOn: [`zu://${desk}/arc/deck/talk`],
    });
    expect(page.items).toMatchObject([
      {
        kind: "article",
        role: "creator",
        id: `zu://${desk}/arc/article/${key}`,
        href: expect.stringMatching(edition ? /\?article=en$/ : /\?article=$/),
        isBasedOn: [`zu://${desk}/arc/deck/talk`],
      },
    ]);
  }
  expect((await unwrapOutcome(model.commands.credits.run({ target: desk }))).items).toEqual([]);
  expect(device.activeUnits()).toBe(units + 1);
  device.dispose();
  expect(device.activeUnits()).toBe(0);
});

test("garden command schemas and offline read checks pass with hung host", async () => {
  const device = start(garden, { me: ME, city: CITY, roles: ["coordinator"], offline: true, hangHost: true });
  const model = device.model<GardenModel>("garden");
  expect(checkCommandSchemas("garden", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("garden", model.commands)).toEqual([]);
  device.dispose();
});

test("static import followed immediately by studio publish keeps the newly uploaded index.html instead of reverting to stale studio draft", async () => {
  const device = start(garden, { me: ME, city: CITY, residents: [ME], roles: ["coordinator"] });
  const model = device.model<GardenModel>("garden");
  await unwrapOutcome(model.commands.takeName.run({ name: "@logan" }));
  await unwrapOutcome(
    model.commands.import.run({
      format: "studio",
      files: [
        {
          path: "/index.html",
          bytes: new TextEncoder().encode("<!doctype html><html><body><h1>Old Studio Draft</h1></body></html>"),
          type: "text/html",
        },
      ],
    }),
  );
  await unwrapOutcome(model.commands.publish.run({ mode: "studio" }));
  const oldIndex = device.records("site/index").at(-1);
  const newHtml =
    '<!doctype html><html><head><link rel="stylesheet" href="/styles.css"></head><body><h1>New Static Site</h1></body></html>';
  await unwrapOutcome(
    model.commands.import.run({
      format: "static",
      files: [
        { path: "/index.html", bytes: new TextEncoder().encode(newHtml), type: "text/html" },
        { path: "/styles.css", bytes: new TextEncoder().encode("body { color: #111; }"), type: "text/css" },
      ],
    }),
  );
  const staticIndex = device.records("site/index").at(-1);
  const published = await unwrapOutcome(model.commands.publish.run({ mode: "studio" }));
  expect(published.status).toBe("done");
  expect(published.kind).toBe("static");
  const afterStudioPublish = device.records("site/index").at(-1);
  const oldFiles = (oldIndex?.body as { files?: Record<string, unknown> } | undefined)?.files ?? {};
  const staticFiles = (staticIndex?.body as { files?: Record<string, unknown> } | undefined)?.files ?? {};
  const afterFiles = (afterStudioPublish?.body as { files?: Record<string, unknown> } | undefined)?.files ?? {};
  expect(afterFiles["/index.html"]).toEqual(staticFiles["/index.html"]);
  expect(afterFiles["/index.html"]).not.toEqual(oldFiles["/index.html"]);
  expect(afterFiles["/styles.css"]).toEqual(staticFiles["/styles.css"]);
  device.dispose();
});

test("setCard and import with caller own @handle in seat update caller card and site while delegated visa studio import writes to the visa seat", async () => {
  const device = start(garden, { me: ME, city: CITY, residents: [ME], roles: ["coordinator"] });
  const model = device.model<GardenModel>("garden");
  await unwrapOutcome(model.commands.takeName.run({ name: "@logan" }));
  const cardRes = await unwrapOutcome(
    model.commands.setCard.run({
      seat: "@logan",
      name: "Logan",
      bio: "Updated own bio via self seat.",
      links: [{ label: "Home", url: "https://example.org" }],
    }),
  );
  expect(cardRes).toEqual({
    owner: ME,
    name: "Logan",
    bio: "Updated own bio via self seat.",
    linksCount: 1,
  });
  const staticSelf = await unwrapOutcome(
    model.commands.import.run({
      format: "static",
      seat: "@Logan",
      files: [
        {
          path: "/index.html",
          bytes: new TextEncoder().encode("<!doctype html><html><body><h1>Logan Own Static</h1></body></html>"),
          type: "text/html",
        },
      ],
    }),
  );
  expect(staticSelf.fileCount).toBe(1);
  const openedSelf = await unwrapOutcome(model.commands.open.run({ name: "@logan" }));
  expect(openedSelf.owner).toBe(ME);
  expect(openedSelf.upload?.name).toBe("Logan");
  expect(openedSelf.upload?.paths).toContain("/index.html");
  const studioSelf = await unwrapOutcome(
    model.commands.import.run({
      format: "studio",
      seat: "visa:@logan",
      files: [
        {
          path: "/index.html",
          bytes: new TextEncoder().encode("<!doctype html><html><body><h1>Logan Own Studio</h1></body></html>"),
          type: "text/html",
        },
      ],
    }),
  );
  expect(studioSelf.format).toBe("studio");
  expect(studioSelf.rev).toBeGreaterThan(0);
  const secret = new Uint8Array(32).fill(9);
  const now = device.ctx.clock.now();
  device.seed(ME, {
    type: INVITE_TYPE,
    key: seatInviteKey("guest"),
    to: CITY,
    body: { hash: sha256(secret), seat: seatLock(secret), until: now + 86_400_000 },
  });
  const visaCid = device.records(INVITE_TYPE)[0]?.cid.toString() ?? "";
  const guestDid = seatDid(visaCid);
  const delegatedStudio = await unwrapOutcome(
    model.commands.import.run({
      format: "studio",
      seat: "@guest",
      files: [
        {
          path: "/index.html",
          bytes: new TextEncoder().encode("<!doctype html><html><body><h1>Guest Visa Site</h1></body></html>"),
          type: "text/html",
        },
      ],
    }),
  );
  expect(delegatedStudio.fileCount).toBe(1);
  const openedGuest = await unwrapOutcome(model.commands.open.run({ name: "@guest" }));
  expect(openedGuest.owner).toBe(guestDid);
  expect(openedGuest.upload?.paths).toContain("/index.html");
  device.dispose();
});

test("cold-start headless reads and writes work immediately on a seeded offline device without UI subscribers", async () => {
  const device = start(garden, { me: ME, city: CITY, residents: [ME, OTHER], roles: ["coordinator"], offline: true, hangHost: true });
  device.seed(OTHER, { type: "garden/name", key: "bob", to: CITY, body: {} });
  device.seed(OTHER, { type: "site/card", key: "card", to: CITY, body: { name: "Bob", bio: "Seeded resident", links: [] } });
  device.seed(OTHER, {
    type: "site/page",
    key: "home",
    to: CITY,
    body: {
      title: "Bob",
      pageTitle: "Bob Home",
      text: "Hello from Bob",
      order: 0,
      home: true,
      blocks: [{ id: "b1", type: "paragraph", content: [{ text: "Hello from Bob" }] }],
    },
  });
  device.seed(OTHER, {
    type: "site/index",
    key: "site",
    to: CITY,
    body: { kind: "garden", root: "home", pages: ["home"], cids: [], style: {}, files: {} },
  });

  const model = device.model<GardenModel>("garden");
  const listed = await model.commands.list.run({});
  expect(listed.ok).toBe(true);
  if (!listed.ok) return;
  expect(listed.data.exhibits).toHaveLength(1);
  const bob = listed.data.exhibits[0];
  expect(bob?.handle).toBe("bob");
  expect(bob?.name).toBe("Bob");

  const shownByHandle = await model.commands.show.run({ target: "@bob" });
  expect(shownByHandle.ok).toBe(true);
  if (shownByHandle.ok) {
    expect(shownByHandle.data.owner).toBe(OTHER);
    expect(shownByHandle.data.pages[0]?.text).toContain("Hello from Bob");
  }

  const shownByCode = await model.commands.show.run({ target: bob?.code ?? "" });
  expect(shownByCode.ok).toBe(true);
  if (shownByCode.ok) {
    expect(shownByCode.data.handle).toBe("bob");
  }

  const exportedBob = await model.commands.export.run({ target: "@bob", format: "markdown" });
  expect(exportedBob.ok).toBe(true);
  if (exportedBob.ok) {
    expect(exportedBob.data.content).toContain("Hello from Bob");
  }

  const featured = await model.commands.setFeatured.run({ handles: ["@bob"] });
  expect(featured.ok).toBe(true);
  if (featured.ok) {
    expect(featured.data.handles).toEqual(["bob"]);
  }

  const missing = await model.commands.show.run({ target: "@missing" });
  expect(missing.ok).toBe(false);
  if (!missing.ok) {
    expect(missing.error.code).toBe("not_found");
    expect(missing.error.nextStep).toBeTruthy();
  }
  device.dispose();
});

test("setCard, setPage, publish, export, import, unpublish, reshow, keepFile, and readFile work end-to-end", async () => {
  const device = start(garden, { me: ME, city: CITY, residents: [ME], roles: ["coordinator"] });
  const model = device.model<GardenModel>("garden");

  const claimed = await model.commands.takeName.run({ name: "@ada" });
  expect(claimed.ok).toBe(true);

  const card = await model.commands.setCard.run({
    name: "Ada",
    bio: "Building local-first tools.",
    links: [{ label: "Site", url: "https://example.org" }],
  });
  expect(card.ok).toBe(true);
  if (card.ok) {
    expect(card.data.name).toBe("Ada");
    expect(card.data.linksCount).toBe(1);
  }

  const page = await model.commands.setPage.run({
    title: "Notes",
    markdown: "# Welcome\n\n- First item\n- [x] Done task\n\n> A quote",
  });
  expect(page.ok).toBe(true);
  if (page.ok) {
    expect(page.data.blockCount).toBeGreaterThanOrEqual(4);
  }

  const pub = await model.commands.publish.run({ mode: "garden" });
  expect(pub.ok).toBe(true);
  if (pub.ok) {
    expect(pub.data.status).toBe("done");
    expect(pub.data.handle).toBe("ada");
  }

  const exportedJson = await model.commands.export.run({ format: "json" });
  expect(exportedJson.ok).toBe(true);
  if (!exportedJson.ok) return;

  const imported = await model.commands.import.run({
    format: "garden",
    bytes: new TextEncoder().encode(exportedJson.data.content),
    filename: "ada.garden.json",
  });
  expect(imported.ok).toBe(true);
  if (imported.ok) {
    expect(imported.data.pageCount).toBeGreaterThanOrEqual(1);
  }

  const zipBytes = writeZip([
    { path: "/index.html", bytes: new TextEncoder().encode("<!doctype html><h1>Static</h1>"), type: "text/html" },
  ]);
  const importedZip = await model.commands.import.run({
    format: "zip",
    bytes: zipBytes,
    filename: "site.zip",
  });
  expect(importedZip.ok).toBe(true);
  if (importedZip.ok) {
    expect(importedZip.data.fileCount).toBe(1);
  }

  const unpub = await model.commands.unpublish.run({});
  expect(unpub.ok).toBe(true);
  if (unpub.ok) expect(unpub.data.unpublished).toBe(true);

  const shown = await model.commands.show.run({});
  expect(shown.ok).toBe(true);
  if (shown.ok) {
    const versionCode = shown.data.versions.find((v) => !v.off)?.code;
    expect(versionCode).toBeTruthy();
    if (versionCode) {
      const reshown = await model.commands.reshow.run({ id: versionCode });
      expect(reshown.ok).toBe(true);
    }
  }

  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const kept = await model.commands.keepFile.run({ bytes: png, mime: "image/png" });
  expect(kept.ok).toBe(true);
  if (kept.ok) {
    const read = await model.commands.readFile.run({ cid: kept.data.cid, dataUrl: true, mime: "image/png" });
    expect(read.ok).toBe(true);
    if (read.ok) {
      expect(read.data.bytes).toEqual(png);
      expect(read.data.dataUrl?.startsWith("data:image/png;base64,")).toBe(true);
    }
  }

  device.dispose();
});

function expectCommandError(
  res: { readonly ok: boolean; readonly error?: { readonly code: string; readonly retryable: boolean; readonly nextStep?: string } },
  code: "forbidden" | "not_found" | "invalid",
): void {
  expect(res.ok).toBe(false);
  if (res.ok || !res.error) return;
  expect(res.error.code).toBe(code);
  expect(res.error.retryable).toBe(false);
  expect(typeof res.error.nextStep === "string" && res.error.nextStep.trim().length > 0).toBe(true);
}

test("unauthorized garden writes return forbidden with retryable false and nextStep", async () => {
  const residentDevice = start(garden, { me: ME, city: CITY, residents: [ME, OTHER], roles: [], offline: true, hangHost: true });
  const residentModel = residentDevice.model<GardenModel>("garden");
  expectCommandError(await residentModel.commands.setFeatured.run({ handles: ["@bob"] }), "forbidden");
  residentDevice.dispose();

  const signedOutDevice = start(garden, { me: "", city: CITY, residents: [OTHER], roles: [], offline: true, hangHost: true });
  const signedOutModel = signedOutDevice.model<GardenModel>("garden");
  expectCommandError(await signedOutModel.commands.setFeatured.run({ handles: ["@bob"] }), "forbidden");
  expectCommandError(await signedOutModel.commands.takeName.run({ name: "visitor" }), "forbidden");
  expectCommandError(await signedOutModel.commands.setCard.run({ name: "Visitor", bio: "Hi" }), "forbidden");
  expectCommandError(await signedOutModel.commands.setPage.run({ markdown: "# Hello" }), "forbidden");
  expectCommandError(await signedOutModel.commands.publish.run({ mode: "garden" }), "forbidden");
  expectCommandError(await signedOutModel.commands.unpublish.run({}), "forbidden");
  expectCommandError(await signedOutModel.commands.reshow.run({ kind: "garden" }), "forbidden");
  expectCommandError(await signedOutModel.commands.import.run({ format: "markdown", markdown: "# Hi" }), "forbidden");
  expectCommandError(await signedOutModel.commands.keepFile.run({ bytes: new Uint8Array([1, 2, 3]), mime: "image/png" }), "forbidden");
  signedOutDevice.dispose();
});

test("missing garden pages and targets return not_found with retryable false and nextStep", async () => {
  const device = start(garden, { me: ME, city: CITY, residents: [ME, OTHER], roles: ["coordinator"], offline: true, hangHost: true });
  device.seed(ME, { type: "garden/name", key: "ada", to: CITY, body: {} });
  device.seed(OTHER, { type: "garden/name", key: "bob", to: CITY, body: {} });
  device.seed(OTHER, { type: "site/card", key: "card", to: CITY, body: { name: "Bob", bio: "Resident", links: [] } });
  device.seed(OTHER, {
    type: "site/page",
    key: "home",
    to: CITY,
    body: {
      title: "Bob",
      pageTitle: "Bob Home",
      text: "Hello from Bob",
      order: 0,
      home: true,
      blocks: [{ id: "b1", type: "paragraph", content: [{ text: "Hello from Bob" }] }],
    },
  });
  device.seed(OTHER, {
    type: "site/index",
    key: "site",
    to: CITY,
    body: { kind: "garden", root: "home", pages: ["home"], cids: [], style: {}, files: {} },
  });

  const model = device.model<GardenModel>("garden");

  expectCommandError(await model.commands.show.run({ page: "missing" }), "not_found");
  expectCommandError(await model.commands.show.run({ target: "@ada", page: "missing" }), "not_found");
  expectCommandError(await model.commands.show.run({ target: "@bob", page: "missing" }), "not_found");
  expectCommandError(await model.commands.export.run({ page: "missing" }), "not_found");
  expectCommandError(await model.commands.export.run({ target: "@bob", page: "missing" }), "not_found");
  expectCommandError(await model.commands.export.run({ target: "@missing" }), "not_found");
  expectCommandError(await model.commands.reshow.run({ id: "missing-version" }), "not_found");
  expectCommandError(await model.commands.readFile.run({ cid: "missing-cid" }), "not_found");

  device.dispose();
});

test("malformed garden handles and import payloads return invalid with retryable false and nextStep", async () => {
  const device = start(garden, { me: ME, city: CITY, residents: [ME], roles: ["coordinator"], offline: true, hangHost: true });
  device.seed(ME, { type: "garden/name", key: "ada", to: CITY, body: {} });
  const model = device.model<GardenModel>("garden");

  expectCommandError(await model.commands.takeName.run({ name: "bad handle!" }), "invalid");
  expectCommandError(await model.commands.takeName.run({ name: "-leading-hyphen" }), "invalid");
  expectCommandError(await model.commands.takeName.run({ name: "a" }), "invalid");

  expectCommandError(
    await model.commands.import.run({
      format: "garden",
      bytes: new TextEncoder().encode("{corrupt json"),
      filename: "broken.garden.json",
    }),
    "invalid",
  );
  expectCommandError(
    await model.commands.import.run({
      format: "zip",
      bytes: new TextEncoder().encode("not a valid zip archive payload"),
      filename: "broken.zip",
    }),
    "invalid",
  );
  expectCommandError(
    await model.commands.import.run({
      format: "static",
      files: [{ path: "/about.html", bytes: new TextEncoder().encode("<h1>No index</h1>"), type: "text/html" }],
    }),
    "invalid",
  );

  device.dispose();
});

test("garden open, loadTapeQuotes, list, and show enforce ret schemas and cursor pagination", async () => {
  const THIRD = "did:zu:carol";
  const FOURTH = "did:zu:dave";
  const device = start(garden, {
    me: ME,
    city: CITY,
    residents: [ME, OTHER, THIRD, FOURTH],
    roles: ["coordinator"],
    offline: true,
    hangHost: true,
  });
  for (const [did, handle, name] of [
    [OTHER, "bob", "Bob"],
    [THIRD, "carol", "Carol"],
    [FOURTH, "dave", "Dave"],
  ] as const) {
    device.seed(did, { type: "garden/name", key: handle, to: CITY, body: {} });
    device.seed(did, { type: "site/card", key: "card", to: CITY, body: { name, bio: `${name} bio`, links: [] } });
    device.seed(did, {
      type: "site/page",
      key: "home",
      to: CITY,
      body: {
        title: name,
        pageTitle: `${name} Home`,
        text: `Hello from ${name}`,
        order: 0,
        home: true,
        blocks: [{ id: "b1", type: "paragraph", content: [{ text: `Hello from ${name}` }] }],
      },
    });
    device.seed(did, {
      type: "site/index",
      key: "site",
      to: CITY,
      body: { kind: "garden", root: "home", pages: ["home"], cids: [], style: {}, files: {} },
    });
  }

  const model = device.model<GardenModel>("garden");

  for (const spec of Object.values(model.commands)) {
    expect(spec.ret).toBeDefined();
  }

  const openedBob = await model.commands.open.run({ name: "@bob" });
  expect(openedBob.ok).toBe(true);
  if (openedBob.ok) {
    expect(openedBob.data.owner).toBe(OTHER);
    expect(openedBob.data.site).not.toBeNull();
  }

  const openedInvalid = await model.commands.open.run({ name: "bad handle!" });
  expect(openedInvalid.ok).toBe(true);
  if (openedInvalid.ok) {
    expect(openedInvalid.data.owner).toBeUndefined();
    expect(openedInvalid.data.site).toBeNull();
  }

  const quotesRes = await model.commands.loadTapeQuotes.run({ itemId: "missing-tape", limit: 2 });
  expect(quotesRes.ok).toBe(true);
  if (quotesRes.ok) {
    expect(quotesRes.data.quotes).toEqual([]);
    expect(quotesRes.data.nextCursor).toBeUndefined();
  }

  const ls1 = await model.commands.list.run({ limit: 2 });
  expect(ls1.ok).toBe(true);
  if (!ls1.ok) return;
  expect(ls1.data.exhibits).toHaveLength(2);
  expect(ls1.data.nextCursor).toBeTruthy();
  const ls2 = await model.commands.list.run({ limit: 2, cursor: ls1.data.nextCursor ?? "" });
  expect(ls2.ok).toBe(true);
  if (!ls2.ok) return;
  expect(ls2.data.exhibits).toHaveLength(1);
  expect(ls2.data.nextCursor).toBeUndefined();

  await model.commands.setPage.run({ pageId: "p1", title: "One", markdown: "# One" });
  await model.commands.setPage.run({ pageId: "p2", title: "Two", markdown: "# Two" });
  const sh1 = await model.commands.show.run({ limit: 2 });
  expect(sh1.ok).toBe(true);
  if (!sh1.ok) return;
  expect(sh1.data.pages).toHaveLength(2);
  expect(sh1.data.nextCursor).toBe("2");
  const sh2 = await model.commands.show.run({ limit: 2, cursor: sh1.data.nextCursor ?? "" });
  expect(sh2.ok).toBe(true);
  if (!sh2.ok) return;
  expect(sh2.data.pages.length).toBeGreaterThanOrEqual(1);
  expect(sh2.data.nextCursor).toBeUndefined();

  const stubOps: Parameters<typeof gardenCommands>[0] = {
    credits: async () => undefined,
    reading: async () => undefined,
    readState: async () => ({
      garden: model.sources.garden.getSnapshot(),
      draft: model.sources.draft.getSnapshot(),
    }),
    newId: () => "id1",
    setDraftPage: async () => ({ pageId: "home", title: "Home", blockCount: 0, rev: 1 }),
    swapDraft: async () => {},
    setCard: async () => ({ owner: ME, name: "Ada", bio: "", linksCount: 0 }),
    takeName: async () => {},
    publish: async () => ({ status: "done" }),
    unpublish: async () => ({ unpublished: true }),
    reshow: async () => {},
    showForm: async () => {},
    uploadSite: async () => {},
    seatSite: async () => {},
    setStudioLinks: async () => 1,
    studioDraft: async () => ({ owner: ME, rev: 0, files: [] }),
    previewStudio: () => "",
    importStudioFiles: async () => 1,
    setFeatured: async () => {},
    keepFile: async () => ({ cid: "bafy", size: 1, mime: "image/png" }),
    readFile: async () => undefined,
    open: async () => JSON.parse('{"owner":"did:zu:ada","site":"broken"}'),
    resolve: async () => ({ kind: "", id: "" }),
    fillCard: async () => {},
    generateStudioSite: async () => {},
    loadTapeQuotes: async () => [
      { timeMs: 1_000, timeLabel: "0:01", speaker: "Ada", text: "Quote 1", marked: true },
      { timeMs: 2_000, timeLabel: "0:02", speaker: "Bob", text: "Quote 2", marked: false },
      { timeMs: 3_000, timeLabel: "0:03", speaker: "Ada", text: "Quote 3", marked: true },
    ],
  };
  const custom = gardenCommands(stubOps);
  const tq1 = await custom.loadTapeQuotes.run({ itemId: "item-1", limit: 2 });
  expect(tq1.ok).toBe(true);
  if (tq1.ok) {
    expect(tq1.data.quotes.map((q) => q.text)).toEqual(["Quote 1", "Quote 2"]);
    expect(tq1.data.nextCursor).toBe("2");
    const tq2 = await custom.loadTapeQuotes.run({ itemId: "item-1", limit: 2, cursor: tq1.data.nextCursor ?? "" });
    expect(tq2.ok).toBe(true);
    if (tq2.ok) {
      expect(tq2.data.quotes.map((q) => q.text)).toEqual(["Quote 3"]);
      expect(tq2.data.nextCursor).toBeUndefined();
    }
  }
  const badOpen = await custom.open.run({ name: "@ada" });
  expect(badOpen.ok).toBe(false);
  if (!badOpen.ok) {
    expect(badOpen.error.code).toBe("invalid");
    expect(badOpen.error.field).toBe("site");
  }

  const uploadedSeats: Array<{ seat: string; files: readonly { path: string; type: string; bytes: Uint8Array }[] }> = [];
  const htmlBytes = new TextEncoder().encode("<!doctype html><h1>Creator</h1>");
  const cidOps: Parameters<typeof gardenCommands>[0] = {
    ...stubOps,
    readFile: async (cid) => (cid === "bafkreicreatorhtml" ? htmlBytes : undefined),
    seatSite: async (seat, files) => {
      uploadedSeats.push({ seat, files });
    },
  };
  const cidCmds = gardenCommands(cidOps);
  const importedByCid = await cidCmds.import.run({
    format: "static",
    seat: "@alice",
    files: [{ path: "/index.html", cid: "bafkreicreatorhtml" }],
  });
  expect(importedByCid.ok).toBe(true);
  expect(uploadedSeats).toEqual([
    {
      seat: "@alice",
      files: [{ path: "/index.html", type: "text/html", bytes: htmlBytes }],
    },
  ]);

  const missingCid = await cidCmds.import.run({
    format: "static",
    seat: "@alice",
    files: [{ path: "/index.html", cid: "bafkreimissing" }],
  });
  expect(missingCid.ok).toBe(false);
  if (!missingCid.ok) {
    expect(missingCid.error.code).toBe("not_found");
  }

  device.dispose();
});

const SAMPLE_PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 3, 32, 0, 0, 1, 144, 8, 2, 0, 0, 0]);

test("htmlToManuscript and manuscriptToHtml round-trip all supported Studio formatting losslessly and reject lossy HTML", () => {
  const imageMap = new Map([
    [
      "/assets/diagram.png",
      {
        cid: "bafkreidiagramcid",
        mime: "image/png",
        size: SAMPLE_PNG.byteLength,
        bytes: SAMPLE_PNG,
        w: 800,
        h: 400,
        photo: "photo-diagram",
        title: "Diagram",
      },
    ],
  ]);

  const richHtml = [
    '<p>Opening prose with <strong>bold emphasis</strong> and an <a href="https://zuzalu.city/docs">inline link</a> before any section.</p>',
    "<p><em>An editorial note rendered as a whole italic paragraph.</em></p>",
    "<h2>First Section</h2>",
    "<h3>Subheading Inside Section</h3>",
    '<ul><li><p>First bullet with <strong>bold</strong></p></li><li><p>Second bullet with <a href="https://example.org/a">link</a></p></li></ul>',
    "<ol><li><p>Step one</p></li><li><p>Step two</p></li></ol>",
    '<blockquote data-cite="Ada Lovelace, Notes"><p>The Analytical Engine weaves <strong>algebraic</strong> patterns.</p></blockquote>',
    '<figure><img src="/assets/diagram.png" alt="Three-tier protocol diagram"><figcaption>Figure 1: <strong>Local-first</strong> storage <a href="https://example.org/spec">spec</a></figcaption></figure>',
  ].join("");

  const first = htmlToManuscript({
    title: "Designing Durable Publications",
    summary: "A concise lead summary for readers and feeds.",
    html: richHtml,
    resolveImage: (src) => imageMap.get(src),
  });
  expect(first.ok).toBe(true);
  if (!first.ok) return;

  expect(first.manuscript.title).toBe("Designing Durable Publications");
  expect(first.manuscript.lead).toBe("A concise lead summary for readers and feeds.");
  expect(first.manuscript.sections).toHaveLength(2);
  expect(first.manuscript.sections[0]?.title).toBeUndefined();
  expect(first.manuscript.sections[0]?.paragraphs[0]).toMatchObject({
    text: "Opening prose with bold emphasis and an inline link before any section.",
    marks: [[19, 32]],
    links: [{ start: 40, end: 51, href: "https://zuzalu.city/docs" }],
  });
  expect(first.manuscript.sections[0]?.paragraphs[1]).toMatchObject({
    kind: "note",
    text: "An editorial note rendered as a whole italic paragraph.",
  });
  expect(first.manuscript.sections[1]?.title).toBe("First Section");
  expect(first.manuscript.sections[1]?.paragraphs.map((p) => p.kind ?? "para")).toEqual([
    "sub",
    "point",
    "point",
    "step",
    "step",
    "quote",
    "figure",
  ]);
  expect(first.manuscript.sections[1]?.paragraphs[5]).toMatchObject({
    kind: "quote",
    text: "The Analytical Engine weaves algebraic patterns.",
    marks: [[29, 38]],
    cite: "Ada Lovelace, Notes",
  });
  expect(first.manuscript.sections[1]?.paragraphs[6]).toMatchObject({
    kind: "figure",
    photo: "photo-diagram",
    cid: "bafkreidiagramcid",
    mime: "image/png",
    w: 800,
    h: 400,
    alt: "Three-tier protocol diagram",
    text: "Figure 1: Local-first storage spec",
    marks: [[10, 21]],
    links: [{ start: 30, end: 34, href: "https://example.org/spec" }],
  });

  const roundTrippedHtml = manuscriptToHtml(first.manuscript, (p) => (p.cid === "bafkreidiagramcid" ? "/assets/diagram.png" : undefined));
  const second = htmlToManuscript({
    title: roundTrippedHtml.title,
    summary: roundTrippedHtml.summary,
    html: roundTrippedHtml.html,
    resolveImage: (src) => imageMap.get(src),
  });
  expect(second).toEqual(first);

  const lossyCases: ReadonlyArray<readonly [string, string]> = [
    ["code block", "<pre><code>const x = 1;</code></pre>"],
    ["inline code", "<p>Run <code>npm test</code> first.</p>"],
    ["partial inline italic", "<p>Only <em>one word</em> is italic.</p>"],
    ["strikethrough", "<p>Old <s>price</s> text.</p>"],
    ["horizontal rule", "<p>Before</p><hr><p>After</p>"],
    ["table", "<table><tr><td>Cell</td></tr></table>"],
    ["nested list", "<ul><li><p>Outer</p><ul><li><p>Inner</p></li></ul></li></ul>"],
    ["external image", '<p>Intro</p><img src="https://cdn.example.org/unhosted.png" alt="External">'],
    ["overlong paragraph", `<p>${"a".repeat(4001)}</p>`],
    ["overlong heading", `<h2>${"h".repeat(201)}</h2><p>Body</p>`],
  ];
  for (const [label, html] of lossyCases) {
    const res = htmlToManuscript({
      title: "Valid Title",
      summary: "Valid summary.",
      html,
      resolveImage: (src) => imageMap.get(src),
    });
    expect(res.ok, `Expected loss gate to block ${label}`).toBe(false);
    if (!res.ok) expect(res.problems[0]?.length).toBeGreaterThan(5);
  }
});

test("Garden single-article publish enforces site readiness and loss gate, avoids site/index republishes, supports editions, and recovers unpublished articles on a second device", async () => {
  const authorDid = "did:web:ada.example";
  let siteIndexWrites = 0;
  let archiveDevice!: ReturnType<typeof start>;
  const bus = {
    async listApps() {
      return [];
    },
    async describeApp() {
      return undefined;
    },
    async invoke(app: string, command: string, args: Readonly<Record<string, unknown>>) {
      if (app !== "archive") throw new Error(`Unexpected app ${app}`);
      const cmds = archiveDevice.model<ArchiveModel>("archive").commands as unknown as Record<
        string,
        { run: (a: Readonly<Record<string, unknown>>) => Promise<unknown> }
      >;
      const spec = cmds[command];
      if (!spec) throw new Error(`Missing archive command ${command}`);
      archiveDevice.tick(1000);
      const out = (await spec.run(args)) as { ok: boolean; data?: Record<string, unknown>; error?: unknown };
      for (const type of ["arc/article", "arc/file", "arc/mark", "arc/sharer"] as const) {
        for (const rec of archiveDevice.records(type)) {
          if (rec.header.body === null) continue;
          gardenDevice.seed(rec.header.by, {
            type: rec.header.type,
            key: rec.header.key,
            to: rec.header.to ?? CITY,
            at: Number(rec.header.at),
            body: rec.body as ValueMap,
          });
          const fileCid =
            rec.header.type === "arc/article"
              ? (rec.body as { readonly file?: string }).file
              : rec.header.type === "arc/file"
                ? (rec.body as { readonly file?: { readonly cid?: string } }).file?.cid
                : undefined;
          if (fileCid) {
            const bytes = await archiveDevice.ctx.files.read(fileCid);
            if (bytes) await gardenDevice.ctx.files.put(bytes, rec.header.type === "arc/article" ? "application/json" : "image/png");
          }
        }
      }
      await gardenDevice.settle();
      return out as ActionOutcome<unknown>;
    },
  };

  archiveDevice = start(archive, { me: authorDid, city: CITY, residents: [authorDid], now: 1_750_000_000_000 });
  const gardenDevice = start(garden, {
    me: authorDid,
    city: CITY,
    residents: [authorDid],
    now: 1_750_000_000_000,
    commandBus: bus,
  });
  try {
    const model = gardenDevice.model<GardenModel>("garden");
    const cmds = model.commands as unknown as Record<
      string,
      {
        run: (
          args: Record<string, unknown>,
        ) => Promise<{ ok: boolean; data?: Record<string, unknown>; error?: { code?: string; message?: string } }>;
      }
    >;
    expect(cmds.publishArticle).toBeDefined();
    expect(cmds.unpublishArticle).toBeDefined();
    expect(cmds.republishArticle).toBeDefined();
    expect(cmds.loadArticleEdition).toBeDefined();
    if (!cmds.publishArticle || !cmds.unpublishArticle || !cmds.republishArticle || !cmds.loadArticleEdition) return;

    const draft = {
      ...createStudioArticleDraft({ id: "draft-1", now: 1_750_000_000_000 }),
      title: "Civic Gardens",
      summary: "How personal sites host durable articles.",
      html: "<h2>Opening</h2><p>First published paragraph.</p>",
    };
    await model.changeStudio((cur) => ({ ...cur, articles: [draft] }));
    expect(gardenDevice.records("site/index")).toHaveLength(0);
    expect(archiveDevice.records("arc/article")).toHaveLength(0);

    const noSite = await cmds.publishArticle.run({ articleId: "draft-1" });
    expect(noSite).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(gardenDevice.records("site/index")).toHaveLength(0);
    expect(archiveDevice.records("arc/article")).toHaveLength(0);

    await unwrapOutcome(model.commands.takeName.run({ name: "ada" }));
    await unwrapOutcome(model.commands.publish.run({ mode: "studio" }));
    siteIndexWrites = gardenDevice.records("site/index").length;
    expect(siteIndexWrites).toBe(1);

    await model.changeStudio((cur) => ({
      ...cur,
      articles: cur.articles.map((a) => (a.id === "draft-1" ? { ...a, html: "<pre><code>unsupported()</code></pre>" } : a)),
    }));
    const blockedByLoss = await cmds.publishArticle.run({ articleId: "draft-1" });
    expect(blockedByLoss).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(archiveDevice.records("arc/article")).toHaveLength(0);
    expect(model.sources.studio.getSnapshot().articles[0]?.html).toBe("<pre><code>unsupported()</code></pre>");

    const uploaded = await unwrapOutcome(model.commands.keepFile.run({ bytes: SAMPLE_PNG, mime: "image/png", studio: true }));
    const chartPath = uploaded.path ?? "/assets/chart.png";
    await model.changeStudio((cur) => ({
      ...cur,
      articles: cur.articles.map((a) =>
        a.id === "draft-1"
          ? {
              ...a,
              html: `<h2>Opening</h2><p>First published paragraph.</p><figure><img src="${chartPath}" alt="Growth chart"><figcaption>Chart caption</figcaption></figure>`,
            }
          : a,
      ),
    }));
    await archiveDevice.ctx.files.put(SAMPLE_PNG, "image/png");

    const pubEn = await cmds.publishArticle.run({ articleId: "draft-1", lang: "en" });
    expect(pubEn).toMatchObject({
      ok: true,
      data: {
        lang: "en",
        status: "published",
        slug: expect.stringMatching(/^civic-gardens-[0-9a-f]{10}$/),
        url: expect.stringMatching(/^\/@ada\/civic-gardens-[0-9a-f]{10}$/),
      },
    });
    expect(gardenDevice.records("site/index")).toHaveLength(siteIndexWrites);
    const workId = String(pubEn.data?.workId ?? "");
    const liveSlug = String(pubEn.data?.slug ?? "");
    expect(workId.startsWith("article-")).toBe(true);

    const reading1 = await model.readPublicationArticle?.(authorDid, "ada", liveSlug, "en");
    expect(reading1).toMatchObject({ status: "ok", title: "Civic Gardens" });
    if (reading1?.status === "ok") {
      expect(reading1.editions.map((e) => e.lang)).toEqual(["en"]);
    }

    const pubZh = await cmds.publishArticle.run({
      work: workId,
      lang: "zh-Hans",
      title: "公民花园",
      summary: "个人站点如何承载持久文章。",
      html: "<h2>开篇</h2><p>第一段中文正文。</p>",
    });
    expect(pubZh).toMatchObject({
      ok: true,
      data: {
        workId,
        lang: "zh-Hans",
        status: "published",
        slug: liveSlug,
        url: `/@ada/${liveSlug}`,
      },
    });
    expect(gardenDevice.records("site/index")).toHaveLength(siteIndexWrites);

    const readingZh = await model.readPublicationArticle?.(authorDid, "ada", liveSlug, "zh-Hans");
    expect(readingZh).toMatchObject({ status: "ok", title: "公民花园" });
    if (readingZh?.status === "ok") {
      expect(readingZh.editions.map((e) => e.lang)).toEqual(["en", "zh-Hans"]);
    }

    const unpub = await cmds.unpublishArticle.run({ work: workId });
    expect(unpub).toMatchObject({ ok: true, data: { workId, hidden: true } });
    expect(archiveDevice.records("arc/mark").at(-1)?.body).toEqual({ to: "hide" });
    expect(await model.readPublicationArticle?.(authorDid, "ada", liveSlug)).toEqual({ status: "not_found" });

    const deviceB = start(garden, {
      me: authorDid,
      city: CITY,
      residents: [authorDid],
      now: 1_750_000_050_000,
      commandBus: {
        ...bus,
        async invoke(app, command, args) {
          const out = await bus.invoke(app, command, args ?? {});
          for (const rec of archiveDevice.records("arc/mark")) {
            if (rec.header.body === null) continue;
            deviceB.seed(rec.header.by, {
              type: rec.header.type,
              key: rec.header.key,
              to: rec.header.to ?? CITY,
              at: Number(rec.header.at),
              body: rec.body as ValueMap,
            });
          }
          await deviceB.settle();
          return out;
        },
      },
    });
    try {
      for (const rec of await gardenDevice.ctx.store.query({ to: CITY })) {
        if (rec.header.body === null) continue;
        deviceB.seed(rec.header.by, {
          type: rec.header.type,
          key: rec.header.key,
          to: rec.header.to ?? CITY,
          at: Number(rec.header.at),
          body: rec.body as ValueMap,
        });
      }
      for (const rec of archiveDevice.records("arc/article")) {
        const cid = (rec.body as { readonly file?: string }).file;
        if (cid) {
          const bytes = await archiveDevice.ctx.files.read(cid);
          if (bytes) await deviceB.ctx.files.put(bytes, "application/json");
        }
      }
      await deviceB.settle();

      const modelB = deviceB.model<GardenModel>("garden");
      const cmdsB = modelB.commands as unknown as typeof cmds;
      const loaded = await cmdsB.loadArticleEdition?.run({ work: workId, lang: "en" });
      expect(loaded).toMatchObject({
        ok: true,
        data: {
          workId,
          lang: "en",
          hidden: true,
          title: "Civic Gardens",
          summary: "How personal sites host durable articles.",
        },
      });
      expect(String(loaded?.data?.html ?? "")).toContain("First published paragraph.");

      const repub = await cmdsB.republishArticle?.run({ work: workId });
      expect(repub).toMatchObject({
        ok: true,
        data: { workId, hidden: false, status: "published", url: `/@ada/${liveSlug}` },
      });
      const readingOnB = await modelB.readPublicationArticle?.(authorDid, "ada", liveSlug);
      expect(readingOnB).toMatchObject({ status: "ok", title: "Civic Gardens" });
    } finally {
      deviceB.dispose();
    }
  } finally {
    gardenDevice.dispose();
    archiveDevice.dispose();
  }
});

test("garden.setCard supports avatar bytes, data URL, existing blob CID, and clearAvatar", async () => {
  const device = start(garden, { me: ME, city: CITY, residents: [ME], roles: ["coordinator"] });
  try {
    const model = device.model<GardenModel>("garden");
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

    const fromBytes = await unwrapOutcome(model.commands.setCard.run({ name: "Ada", avatar: pngBytes }));
    expect(fromBytes.avatarCid).toBeTruthy();
    const firstCid = fromBytes.avatarCid ?? "";
    const storedAfterBytes = device.records("site/card").at(-1)?.body as {
      readonly avatar?: { readonly file?: { readonly hash: string; readonly mime: string } };
    };
    expect(storedAfterBytes.avatar?.file?.hash).toBe(firstCid);
    expect(storedAfterBytes.avatar?.file?.mime).toBe("image/png");

    const fromCid = await unwrapOutcome(model.commands.setCard.run({ name: "Ada", avatarCid: firstCid }));
    expect(fromCid.avatarCid).toBe(firstCid);

    const base64 = Buffer.from(pngBytes).toString("base64");
    const fromDataUrl = await unwrapOutcome(model.commands.setCard.run({ name: "Ada", avatarDataUrl: `data:image/png;base64,${base64}` }));
    expect(fromDataUrl.avatarCid).toBe(firstCid);

    await unwrapOutcome(model.commands.setCard.run({ name: "Ada", clearAvatar: true }));
    const storedAfterClear = device.records("site/card").at(-1)?.body as { readonly avatar?: unknown };
    expect(storedAfterClear.avatar).toBeUndefined();
  } finally {
    device.dispose();
  }
});
