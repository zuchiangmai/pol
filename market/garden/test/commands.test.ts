import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as garden from "../src/index.ts";
import type { GardenModel } from "../src/model.ts";
import { writeZip } from "../src/zip-archive.ts";

const CITY = "did:zu:city";
const ME = "did:zu:ada";
const OTHER = "did:zu:bob";

test("garden command schemas and offline read checks pass with hung host", async () => {
  const device = start(garden, { me: ME, city: CITY, roles: ["coordinator"], offline: true, hangHost: true });
  const model = device.model<GardenModel>("garden");
  expect(checkCommandSchemas("garden", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("garden", model.commands)).toEqual([]);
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
