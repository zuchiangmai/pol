import { claimCode, SEAT_CLAIM_TYPE, seatInviteKey, seatKey, seatLock, unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { INVITE_TYPE, sha256 } from "@pol/zu";
import { expect, test } from "vitest";
import * as garden from "../src/index.ts";
import type { GardenModel } from "../src/model.ts";
import { applyStudioTextEdit, bakeStaticSite, upgradeStudioWithArticlesSection } from "../src/static-baker.ts";

const desk = "did:zu:desk";
const owner = "did:zu:owner";
const city = "did:zu:city";
const bytesOf = (text: string) => new TextEncoder().encode(text);
const textOf = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

async function deviceOf(pages: Readonly<Record<string, string>>, reserved: boolean) {
  const device = start(garden, { me: owner, residents: [desk, owner] });
  const now = device.ctx.clock.now();
  const files: Record<string, { hash: string; mime: string; size: number }> = {};
  for (const [path, text] of Object.entries(pages)) {
    const mime = path.endsWith(".html") ? "text/html" : "image/svg+xml";
    const { cid } = await device.ctx.files.put(bytesOf(text), mime);
    files[path] = { hash: cid, mime, size: text.length };
  }
  const body = { kind: "static", files };
  if (reserved) {
    const secret = new Uint8Array(32).fill(7);
    device.seed(desk, {
      type: INVITE_TYPE,
      key: seatInviteKey("alice"),
      to: city,
      at: now - 3000,
      body: { hash: sha256(secret), seat: seatLock(secret), until: now + 86_400_000 },
    });
    const seat = device.records(INVITE_TYPE)[0]?.cid.toString() ?? "";
    device.seed(desk, { type: "site/index", key: seatKey(seat, "site"), to: city, at: now - 2000, body });
    const card = { name: "Alice Example", bio: "Gardener", links: [] };
    device.seed(desk, { type: "site/card", key: seatKey(seat, "card"), to: city, at: now - 2000, body: card });
    device.seed(owner, { type: SEAT_CLAIM_TYPE, key: seat, to: city, at: now - 1000, body: { code: claimCode(secret) } });
  } else device.seed(owner, { type: "site/index", key: "site", to: city, at: now - 1000, body });
  device.seed(owner, { type: "garden/name", key: "alice", to: city, at: now - 900, body: {} });
  return device;
}

test.each([true, false])("Studio opens the page already published, not a built-in style (prepared by the city: %s)", async (reserved) => {
  const home = '<!doctype html><html><body><h1>Designed for Alice</h1><img src="./logo.svg"></body></html>';
  const device = await deviceOf({ "/index.html": home, "/logo.svg": "<svg/>" }, reserved);
  const model = device.model<GardenModel>("garden");
  await model.openStudio();
  expect(bakeStaticSite(model.sources.studio.getSnapshot(), []).homeHtml).toContain("Designed for Alice");
  const { draft } = await unwrapOutcome(model.commands.studioDraft.run({ includeFiles: true }));
  expect(textOf(draft.files.find((f) => f.path === "/index.html")?.bytes)).toContain("Designed for Alice");
  device.dispose();
});

const files = (device: Awaited<ReturnType<typeof deviceOf>>) =>
  device.records("site/index").find((r) => r.header.by === owner)?.body?.files as
    | Readonly<Record<string, { readonly hash: string }>>
    | undefined;
const fileText = (device: Awaited<ReturnType<typeof deviceOf>>, path: string) =>
  textOf(device.files.get(files(device)?.[path]?.hash ?? "")?.bytes);

test("a claimed page keeps its design when its owner publishes, and stays whole when nothing changed", async () => {
  const pages = {
    "/home.html": "<!doctype html><html><body><h1>Designed for Alice</h1>{{#events}}<p>{{title}}</p>{{/events}}</body></html>",
    "/post.html": "<!doctype html><html><body><article>{{{article.bodyHtml}}}</article></body></html>",
    "/logo.svg": "<svg/>",
  };
  const device = await deviceOf(pages, true);
  const model = device.model<GardenModel>("garden");
  expect(await model.commands.publish.run({ mode: "studio" })).toMatchObject({ ok: true });
  expect(Object.keys(files(device) ?? {}).sort()).toEqual(["/home.html", "/logo.svg", "/post.html"]);
  expect(device.records("site/card").every((r) => r.body?.name === "Alice Example" && r.body?.bio === "Gardener")).toBe(true);
  await model.changeStudio((cur) => applyStudioTextEdit(cur, { editId: "txt-h1-1", value: "Alice, edited" }));
  expect(await model.commands.publish.run({ mode: "studio" })).toMatchObject({ ok: true });
  expect(fileText(device, "/home.html")).toContain("Alice, edited");
  expect(fileText(device, "/home.html")).toContain("{{#events}}");
  expect(fileText(device, "/post.html")).toBe(pages["/post.html"]);
  device.dispose();
});

test("a claimed page whose lists no longer update is refused as it is, then published with live lists", async () => {
  const home =
    '<!doctype html><html><body><h1>Designed for Alice</h1><section data-garden-portfolio="events"><h2 data-collection-title></h2><template><button data-open><b data-title></b></button></template><div data-output></div></section></body></html>';
  const device = await deviceOf({ "/index.html": home }, true);
  const model = device.model<GardenModel>("garden");
  await model.openStudio();
  expect(await model.commands.publish.run({ mode: "studio" })).toMatchObject({
    ok: false,
    error: { messageKey: "This page’s event and article lists no longer update. Update the lists, then publish." },
  });
  await model.changeStudio((cur) => upgradeStudioWithArticlesSection(cur));
  expect(await model.commands.publish.run({ mode: "studio" })).toMatchObject({ ok: true });
  expect(Object.keys(files(device) ?? {})).toEqual(["/home.html"]);
  expect(fileText(device, "/home.html")).toContain("Designed for Alice");
  expect(fileText(device, "/home.html")).toContain("{{#events}}");
  device.dispose();
});

test("a published page that cannot be read is never replaced with a built-in style", async () => {
  const device = await deviceOf({ "/index.html": "<!doctype html><html><body><h1>Designed for Alice</h1></body></html>" }, true);
  device.files.clear();
  const model = device.model<GardenModel>("garden");
  await model.openStudio();
  expect(await model.commands.publish.run({ mode: "studio" })).toMatchObject({ ok: false });
  expect(files(device)).toBeUndefined();
  device.dispose();
});
