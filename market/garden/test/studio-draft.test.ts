import { unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as garden from "../src/index.ts";
import type { GardenModel } from "../src/model.ts";
import { applyStudioTextEdit, bakeStaticSite } from "../src/static-baker.ts";

const me = "did:zu:author";
const page = (title: string) => ({
  path: "index.html",
  type: "text/html",
  bytes: new TextEncoder().encode(
    `<!doctype html><html><head><meta property="og:image" content="cover.jpg"></head><body><h1>${title}</h1><img src="./assets/portrait.png?v=4" onerror="hide()"><button data-garden-portfolio="events"></button></body></html>`,
  ),
});
const portrait = { path: "assets/portrait.png", type: "image/png", bytes: new Uint8Array([1, 2, 3]) };
const cover = { path: "cover.jpg", type: "image/jpeg", bytes: new Uint8Array([4, 5, 6]) };

test("an imported page can explicitly switch to a template and undo without a silent restyle", async () => {
  const device = start(garden, { me, offline: true, hangHost: true });
  const model = device.model<GardenModel>("garden");
  const home = () => bakeStaticSite(model.sources.studio.getSnapshot(), []).homeHtml;
  await unwrapOutcome(model.commands.import.run({ format: "studio", files: [page("First edition")] }));
  expect(home()).toContain("First edition");
  await model.changeStudio(({ externalHtml: _html, ...rest }) => rest);
  expect(home()).not.toContain("First edition");
  expect(await model.studioUndo()).toBe(true);
  expect(home()).toContain("First edition");
  const before = model.sources.studio.getSnapshot().rev;
  expect(await model.commands.generateStudio.run({ prompt: "Try another color" })).toMatchObject({ ok: false });
  expect(model.sources.studio.getSnapshot().rev).toBe(before);
  expect(await model.studioRedo()).toBe(true);
  expect(home()).not.toContain("First edition");
  device.dispose();
});

test("preview is isolated from the device, and the selected draft contains only edited, linked site files", async () => {
  const device = start(garden, { me, offline: true, hangHost: true });
  const model = device.model<GardenModel>("garden");
  const c = model.commands;
  const files = [page("First edition"), portrait, cover, { ...portrait, path: "unrelated.png" }];
  const preview = await unwrapOutcome(c.previewStudio.run({ files }));
  expect(preview).toMatchObject({ owner: me, rev: 0 });
  expect(preview.html).toContain('src="data:image/png;base64,AQID"');
  expect(preview.html).toContain("Content-Security-Policy");
  expect(preview.html).toContain("data-garden-preview-links");
  expect(preview.html).toContain("garden:portfolio:v1");
  expect(preview.html).not.toMatch(/data-edit-id|onerror=|data-garden-studio/);
  expect(model.sources.studio.getSnapshot().rev).toBe(0);
  const saved = await unwrapOutcome(c.import.run({ format: "studio", files, expectedRev: preview.rev, expectedOwner: me }));
  expect(saved.rev).toBe(1);
  await model.changeStudio((cur) => applyStudioTextEdit(cur, { editId: "txt-h1-1", value: "Local correction" }));
  expect(c.studioDraft.confirm).toBe(true);
  expect(await unwrapOutcome(c.studioDraft.run({}))).toEqual({ draft: { owner: me, rev: 2, files: [] } });
  const { draft: edited } = await unwrapOutcome(c.studioDraft.run({ includeFiles: true }));
  expect(edited.files.map((f) => f.path).sort()).toEqual(["/assets/portrait.png", "/cover.jpg", "/index.html"]);
  const html = new TextDecoder().decode(edited.files.find((f) => f.path === "/index.html")?.bytes);
  expect(html).toContain("Local correction");
  expect(html).not.toMatch(/data-edit-id|data-garden-studio|data-garden-preview-links|data:image/);
  expect(edited.files.find((f) => f.path === "/cover.jpg")?.bytes).toEqual(cover.bytes);
  for (const [expectedOwner, expectedRev] of [
    [me, 1],
    ["did:zu:other", 2],
  ] as const) {
    const stale = await c.import.run({ format: "studio", files: [page("Stale")], expectedOwner, expectedRev });
    expect(stale).toMatchObject({ ok: false, error: { code: "conflict" } });
  }
  expect(bakeStaticSite(model.sources.studio.getSnapshot(), []).homeHtml).toContain("Local correction");
  expect(device.records("site/index")).toEqual([]);
  device.dispose();
});

test("undo and a new edit cannot revive a stale revision or the wrong cover", async () => {
  const device = start(garden, { me });
  const model = device.model<GardenModel>("garden");
  const c = model.commands;
  await unwrapOutcome(c.import.run({ format: "studio", files: [page("First"), cover] }));
  const second = await unwrapOutcome(
    c.import.run({
      format: "studio",
      files: [page("Second"), { ...cover, bytes: new Uint8Array([1, 2, 3]) }],
    }),
  );
  if (second.rev === undefined) throw new Error("Expected a Studio revision");
  expect(await model.studioUndo()).toBe(true);
  expect(model.sources.garden.getSnapshot().studioMediaUrls["/cover.jpg"]).toBe("data:image/jpeg;base64,BAUG");
  await model.changeStudio((cur) => ({ ...cur, styleLabel: "New branch" }));
  const stale = await c.import.run({ format: "studio", files: [page("Stale")], expectedRev: second.rev });
  expect(stale).toMatchObject({ ok: false, error: { code: "conflict" } });
  device.dispose();
});

test("a replacement never republishes the old site’s files or overwrites article and portrait assets", async () => {
  const device = start(garden, { me, residents: [me] });
  const model = device.model<GardenModel>("garden");
  const c = model.commands;
  await unwrapOutcome(c.takeName.run({ name: "writer" }));
  const avatar = { ...portrait, path: "media/avatar.png" };
  const article = { ...cover, path: "media/article.jpg" };
  await unwrapOutcome(c.import.run({ format: "studio", files: [page("First"), portrait, cover, avatar, article] }));
  await model.changeStudio((cur) => ({
    ...cur,
    profile: { ...cur.profile, avatarPath: "/media/avatar.png" },
    articles: cur.articles.map((a) => ({ ...a, html: '<img src="/media/article.jpg">' })),
  }));
  const replaced = await unwrapOutcome(c.import.run({ format: "studio", expectedRev: 2, files: [page("Next")] }));
  expect(Object.keys(model.sources.studio.getSnapshot().mediaFiles).sort()).toEqual(["/media/article.jpg", "/media/avatar.png"]);
  expect(Object.keys(model.sources.garden.getSnapshot().studioMediaUrls).sort()).toEqual(["/media/article.jpg", "/media/avatar.png"]);
  expect((await unwrapOutcome(c.studioDraft.run({ includeFiles: true }))).draft.files.map((f) => f.path)).toEqual(["/index.html"]);
  expect(await c.import.run({ format: "studio", files: [page("Next"), { ...article, bytes: portrait.bytes }] })).toMatchObject({
    ok: false,
    error: { code: "conflict" },
  });
  expect(model.sources.studio.getSnapshot().rev).toBe(replaced.rev);
  await unwrapOutcome(c.publish.run({ mode: "studio" }));
  const listed = device.records("site/index")[0]?.body?.files;
  expect(Object.keys(listed ?? {}).sort()).toEqual(["/first-note/index.html", "/index.html", "/media/article.jpg", "/media/avatar.png"]);
  device.dispose();
});

test("the current draft preserves direct edits in their selected language across the next import", async () => {
  const device = start(garden, { me });
  const model = device.model<GardenModel>("garden");
  const c = model.commands;
  const home = new TextEncoder().encode(`<html><body><h1 data-i='["Old","之前","เดิม"]'>Old</h1></body></html>`);
  await unwrapOutcome(c.import.run({ format: "studio", files: [{ ...page(""), bytes: home }] }));
  await model.changeStudio((cur) => applyStudioTextEdit(cur, { editId: "txt-h1-1:zh", value: "已修改" }));
  await model.changeStudio((cur) => applyStudioTextEdit(cur, { editId: "txt-h1-1", value: "New <Title>" }));
  const { draft } = await unwrapOutcome(c.studioDraft.run({ includeFiles: true }));
  await unwrapOutcome(c.import.run({ format: "studio", files: draft.files }));
  const html = bakeStaticSite(model.sources.studio.getSnapshot(), []).homeHtml;
  expect(html).toContain('data-i="[&quot;New &lt;Title&gt;&quot;,&quot;已修改&quot;,&quot;เดิม&quot;]"');
  expect(html).toContain(">New &lt;Title&gt;</h1>");
  device.dispose();
});
