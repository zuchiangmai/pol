import { unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { appWords } from "@pol/locale/words";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { Env } from "../src/client/store.ts";
import { Studio } from "../src/client/studio.tsx";
import * as garden from "../src/index.ts";
import type { GardenModel } from "../src/model.ts";
import {
  applyStudioTextEdit,
  bakeStaticSite,
  createStudioArticleDraft,
  defaultStudioDraft,
  upgradeStudioWithArticlesSection,
} from "../src/static-baker.ts";
import { faceOf } from "./screens/draw.tsx";

const me = "did:zu:author";
const page = (title: string) => ({
  path: "index.html",
  type: "text/html",
  bytes: new TextEncoder().encode(
    `<!doctype html><html><head><meta property="og:image" content="cover.jpg"></head><body><h1>${title}</h1><img src="./assets/portrait.png?v=4" onerror="hide()"></body></html>`,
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
  expect(preview.html).not.toContain("garden:portfolio:v1");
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
    articles: [
      {
        id: "art-1",
        slug: "essay",
        date: "2026-12-01",
        title: "Essay",
        summary: "",
        html: '<img src="/media/article.jpg">',
        enabled: true,
      },
    ],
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
  expect(Object.keys(listed ?? {}).sort()).toEqual(["/essay/index.html", "/index.html", "/media/article.jpg", "/media/avatar.png"]);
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

test("Studio keeps hidden links off the homepage after export, publish and reopen without editing the card", async () => {
  const device = start(garden, { me, residents: [me] });
  const model = device.model<GardenModel>("garden");
  const c = model.commands;
  const links = [{ label: "Site", url: "https://public.example" }];
  await unwrapOutcome(c.takeName.run({ name: "writer" }));
  await unwrapOutcome(c.setCard.run({ name: "Writer", links }));
  const home = async (m: GardenModel) => {
    const { draft } = await unwrapOutcome(m.commands.studioDraft.run({ includeFiles: true }));
    return new TextDecoder().decode(draft.files.find((f) => f.path === "/home.html")?.bytes);
  };
  expect(await home(model)).toContain("https://public.example");
  await unwrapOutcome(c.setStudioLinks.run({ links: [] }));
  expect(await home(model)).not.toContain("https://public.example");
  await unwrapOutcome(c.generateStudio.run({ prompt: "Use a letter layout" }));
  expect(await home(model)).not.toContain("https://public.example");
  await unwrapOutcome(c.publish.run({ mode: "studio" }));
  const hash = model.sources.garden.getSnapshot().lastUpload?.body.files?.["/home.html"]?.hash;
  const published = hash && device.files.get(hash);
  if (!published) throw new Error("Missing published homepage");
  expect(new TextDecoder().decode(published.bytes)).not.toContain("https://public.example");
  expect(device.records("site/card").at(-1)?.body?.links).toEqual(links);
  garden.apply(device.ctx as never);
  const reopened = device.model<GardenModel>("garden");
  expect(await home(reopened)).not.toContain("https://public.example");
  expect(reopened.sources.studio.getSnapshot().links).toEqual([]);
  device.dispose();
});

test("Studio contacts and unpublished card edits stay separate from public card contacts", async () => {
  const device = start(garden, { me, residents: [me] });
  const model = device.model<GardenModel>("garden");
  const c = model.commands;
  await unwrapOutcome(c.takeName.run({ name: "writer" }));
  const links = [{ label: "Site", url: "https://public.example" }];
  await unwrapOutcome(c.setCard.run({ name: "Writer", links }));
  await model.change((d) => ({ ...d, card: { links: [{ label: "Draft", url: "https://draft.example" }] } }));
  await model.changeStudio((s) => ({ ...s, profile: { ...s.profile, name: "New name" } }));
  const home = async () => new TextDecoder().decode((await unwrapOutcome(c.studioDraft.run({ includeFiles: true }))).draft.files[0]?.bytes);
  expect(await home()).not.toContain("https://draft.example");
  await unwrapOutcome(c.setStudioLinks.run({ links: [{ label: "Bookings", url: "book+me@example.org" }] }));
  expect(await home()).toContain('href="mailto:book+me@example.org"');
  await unwrapOutcome(c.publish.run({ mode: "studio" }));
  expect(device.records("site/card").at(-1)?.body).toMatchObject({ name: "New name", links });
  device.dispose();
});

test("setCard accepts an email but rejects an invalid replacement without losing current contacts", async () => {
  const device = start(garden, { me });
  const c = device.model<GardenModel>("garden").commands;
  const email = "book+me@example.org";
  await unwrapOutcome(c.setCard.run({ name: "Writer", links: [{ label: "Bookings", url: email }] }));
  expect(device.records("site/card").at(-1)?.body?.links).toEqual([
    { label: "Bookings", kind: "email", value: email, url: "mailto:book+me@example.org" },
  ]);
  for (const url of [
    "mailto:invalid",
    "mailto:book@example.org?subject=hello",
    "https://book@example.org",
    "https://@example.org",
    "https:///example.org",
    "https://user:password@example.org",
    "mailto:a@example.org%0abcc:x@example.org",
  ]) {
    expect(await c.setCard.run({ links: [{ label: "Bookings", url }] })).toMatchObject({ ok: false, error: { code: "invalid" } });
  }
  expect(device.records("site/card")).toHaveLength(1);
  device.dispose();
});

test("the Studio links command edits only the website draft and can hide all contacts", async () => {
  const device = start(garden, { me });
  const model = device.model<GardenModel>("garden");
  const c = model.commands;
  const links = [{ label: "Bookings", url: "writer@example.org" }];
  expect(await unwrapOutcome(c.setStudioLinks.run({ links }))).toEqual({ rev: 1 });
  expect(model.sources.studio.getSnapshot().links?.[0]?.url).toBe("mailto:writer@example.org");
  expect(await c.setStudioLinks.run({ links: [{ label: "Bookings", url: "name@bad" }] })).toMatchObject({
    ok: false,
    error: { code: "invalid" },
  });
  expect(model.sources.studio.getSnapshot().links).toHaveLength(1);
  expect(await unwrapOutcome(c.setStudioLinks.run({ links: [] }))).toEqual({ rev: 2 });
  expect(model.sources.studio.getSnapshot().links).toEqual([]);
  expect(device.records("site/card")).toHaveLength(0);
  expect(device.records("site/index")).toHaveLength(0);
  device.dispose();
});

test("brand-new and imported Studio sites have zero sample articles and publish zero sample pages or site/page records", async () => {
  const device = start(garden, { me, residents: [me] });
  const model = device.model<GardenModel>("garden");
  const c = model.commands;
  await unwrapOutcome(c.takeName.run({ name: "writer" }));
  expect(model.sources.studio.getSnapshot().articles).toEqual([]);
  await unwrapOutcome(c.publish.run({ mode: "studio" }));
  expect(Object.keys(device.records("site/index").at(-1)?.body?.files ?? {})).toEqual(["/home.html"]);
  expect(device.records("site/page")).toEqual([]);

  await unwrapOutcome(c.import.run({ format: "studio", files: [page("Imported Clean")] }));
  expect(model.sources.studio.getSnapshot().articles).toEqual([]);
  await unwrapOutcome(c.publish.run({ mode: "studio" }));
  expect(Object.keys(device.records("site/index").at(-1)?.body?.files ?? {})).toEqual(["/index.html"]);
  expect(device.records("site/page")).toEqual([]);
  device.dispose();
});

test("publishStudioSite excludes draft-only, deleted-article, and replaced-avatar media while keeping shared published media", async () => {
  const device = start(garden, { me, residents: [me] });
  const model = device.model<GardenModel>("garden");
  const c = model.commands;
  await unwrapOutcome(c.takeName.run({ name: "writer" }));

  const keepImg = async (seedByte: number) => {
    const stored = await unwrapOutcome(
      c.keepFile.run({
        bytes: new Uint8Array([137, 80, 78, 71, seedByte]),
        mime: "image/png",
        studio: true,
      }),
    );
    if (!stored.path) throw new Error("Expected studio media path");
    return { path: stored.path, cid: stored.cid, size: stored.size };
  };

  const draftOnlyImg = await keepImg(1);
  const deletedOnlyImg = await keepImg(2);
  const oldAvatarImg = await keepImg(3);
  const newAvatarImg = await keepImg(4);
  const sharedImg = await keepImg(5);

  await model.changeStudio((cur) => ({
    ...cur,
    coverCid: oldAvatarImg.cid,
    profile: {
      ...cur.profile,
      avatarPath: oldAvatarImg.path,
      avatarCid: oldAvatarImg.cid,
      avatarMime: "image/png",
      avatarSize: oldAvatarImg.size,
    },
    articles: [
      {
        id: "art-pub",
        slug: "live-post",
        date: "2026-12-10",
        title: "Live Post",
        summary: "",
        html: `<p>Live</p><img src="${sharedImg.path}">`,
        enabled: true,
      },
      {
        id: "art-draft",
        slug: "secret-draft",
        date: "2026-12-11",
        title: "Secret Draft",
        summary: "",
        html: `<p>Draft</p><img src="${draftOnlyImg.path}"><img src="${sharedImg.path}">`,
        enabled: false,
      },
      {
        id: "art-deleted",
        slug: "to-delete",
        date: "2026-12-12",
        title: "To Delete",
        summary: "",
        html: `<p>Gone</p><img src="${deletedOnlyImg.path}">`,
        enabled: true,
      },
    ],
  }));

  await model.changeStudio((cur) => ({
    ...cur,
    profile: {
      ...cur.profile,
      avatarPath: newAvatarImg.path,
      avatarCid: newAvatarImg.cid,
      avatarMime: "image/png",
      avatarSize: newAvatarImg.size,
    },
    articles: cur.articles.filter((a) => a.id !== "art-deleted"),
  }));

  await unwrapOutcome(c.publish.run({ mode: "studio" }));
  const indexBody = device.records("site/index").at(-1)?.body as {
    readonly files?: Readonly<Record<string, unknown>>;
    readonly coverSnap?: { readonly coverCid?: string };
  };
  const publishedPaths = Object.keys(indexBody?.files ?? {}).sort();
  expect(publishedPaths).toEqual(["/home.html", "/live-post/index.html", newAvatarImg.path, sharedImg.path].sort());
  expect(publishedPaths).not.toContain(draftOnlyImg.path);
  expect(publishedPaths).not.toContain(deletedOnlyImg.path);
  expect(publishedPaths).not.toContain(oldAvatarImg.path);
  expect(indexBody?.coverSnap?.coverCid).toBe(newAvatarImg.cid);
  device.dispose();
});

test("newly created Studio articles default to private draft and Studio renders a clear URL collision warning on duplicate slugs", () => {
  const created = createStudioArticleDraft({ id: "art-new-1", now: Date.UTC(2026, 11, 21) });
  expect(created.enabled).toBe(false);
  expect(created.slug).toBe("");

  const base = defaultStudioDraft({ name: "Ada", bio: "Writer", now: 1_796_500_000_000 });
  const studio = {
    ...base,
    articles: [
      {
        id: "art-1",
        slug: "One Book",
        date: "2026-12-01",
        title: "One Book",
        summary: "",
        html: "<p>First</p>",
        enabled: true,
      },
      {
        id: "art-2",
        slug: "one-book",
        date: "2026-12-02",
        title: "one-book",
        summary: "",
        html: "<p>Second</p>",
        enabled: true,
      },
    ],
  };
  const { face, drafts, studios, garden: gardenCell } = faceOf({ studio });
  const env: Env = {
    face,
    g: gardenCell.getSnapshot(),
    draft: drafts.getSnapshot(),
    studio: studios.getSnapshot(),
    appTitle: "Garden",
    canEditInAssistant: false,
    ui: {
      hallQuery: "",
      stylingOpen: false,
      studioTab: "write",
      activeArticleId: null,
      zenWriting: false,
      phonePreview: false,
      mobileDrawerOpen: false,
      showPrompt: false,
    },
    uiActions: {
      setHallQuery: () => {},
      setStylingOpen: () => {},
      setStudioTab: () => {},
      setActiveArticleId: () => {},
      setZenWriting: () => {},
      setPhonePreview: () => {},
      setMobileDrawerOpen: () => {},
      setShowPrompt: () => {},
    },
    city: { did: "did:zu:city", name: "City" },
    closed: false,
    t: appWords("garden"),
    go: () => {},
    toast: () => {},
    ask: async () => false,
    useFile: () => undefined,
    useKeyboard: (sel) => sel(0),
  };
  const g = globalThis as { document?: unknown };
  const prevDoc = g.document;
  if (prevDoc === undefined) g.document = { querySelector: () => null };
  let markup = "";
  try {
    markup = renderToStaticMarkup(createElement(Studio, { env, openCard: () => {} }));
  } finally {
    if (prevDoc === undefined) delete g.document;
  }
  expect(markup).toContain('data-slug-conflict="one-book-2"');
  expect(markup).toMatch(/This name is taken\.|这个名字已有人用/);
});

test("standalone Studio article drafts and their images never leak into Publish site, while Studio shows private preview label and site prerequisite guidance", async () => {
  const device = start(garden, { me, residents: [me] });
  const model = device.model<GardenModel>("garden");
  const c = model.commands;

  const secretImgBytes = new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 1, 0, 0, 0, 1, 0, 8, 2, 0, 0, 0,
  ]);
  const kept = await unwrapOutcome(c.keepFile.run({ bytes: secretImgBytes, mime: "image/png", studio: true }));
  const secretPath = kept.path ?? "/assets/unpublished-draft.png";
  const standaloneDraft = {
    ...createStudioArticleDraft({ id: "art-standalone-1", now: Date.UTC(2026, 11, 22) }),
    title: "Confidential Working Draft",
    summary: "Private notes not yet published.",
    html: `<p>Unpublished revision text.</p><figure><img src="${secretPath}" alt="Draft sketch"><figcaption>Sketch</figcaption></figure>`,
  };
  expect((standaloneDraft as { readonly workId?: string }).workId).toMatch(/^article-/);

  await model.changeStudio((cur) => ({
    ...cur,
    articles: [standaloneDraft],
  }));

  expect(device.records("site/index")).toHaveLength(0);
  expect(device.records("arc/article")).toHaveLength(0);

  await unwrapOutcome(c.takeName.run({ name: "author" }));
  await unwrapOutcome(c.publish.run({ mode: "studio" }));
  const indexBody = device.records("site/index").at(-1)?.body as {
    readonly files?: Readonly<Record<string, { readonly cid?: string }>>;
  };
  const publishedPaths = Object.keys(indexBody?.files ?? {});
  expect(publishedPaths).toEqual(["/home.html"]);
  expect(publishedPaths).not.toContain(secretPath);
  const homeCid = indexBody?.files?.["/home.html"]?.cid ?? "";
  const homeBytes = homeCid ? await device.ctx.files.read(homeCid) : undefined;
  const homeText = homeBytes ? new TextDecoder().decode(homeBytes) : "";
  expect(homeText).not.toContain("Confidential Working Draft");

  const {
    face,
    drafts,
    studios,
    garden: gardenCell,
  } = faceOf({
    studio: model.sources.studio.getSnapshot(),
    handle: "",
    shown: { kind: "", off: false, hidden: null },
  });
  const env: Env = {
    face,
    g: gardenCell.getSnapshot(),
    draft: drafts.getSnapshot(),
    studio: studios.getSnapshot(),
    appTitle: "Garden",
    canEditInAssistant: false,
    ui: {
      hallQuery: "",
      stylingOpen: false,
      studioTab: "write",
      activeArticleId: "art-standalone-1",
      zenWriting: false,
      phonePreview: false,
      mobileDrawerOpen: false,
      showPrompt: false,
    },
    uiActions: {
      setHallQuery: () => {},
      setStylingOpen: () => {},
      setStudioTab: () => {},
      setActiveArticleId: () => {},
      setZenWriting: () => {},
      setPhonePreview: () => {},
      setMobileDrawerOpen: () => {},
      setShowPrompt: () => {},
    },
    city: { did: "did:zu:city", name: "City" },
    closed: false,
    t: appWords("garden"),
    go: () => {},
    toast: () => {},
    ask: async () => false,
    useFile: () => undefined,
    useKeyboard: (sel) => sel(0),
  };
  const g = globalThis as { document?: unknown };
  const prevDoc = g.document;
  if (prevDoc === undefined) g.document = { querySelector: () => null };
  let markup = "";
  try {
    markup = renderToStaticMarkup(createElement(Studio, { env, openCard: () => {} }));
  } finally {
    if (prevDoc === undefined) delete g.document;
  }
  expect(markup).toMatch(/Preview — visible only to you|预览 — 仅自己可见/);
  expect(markup).not.toMatch(/View article|查看文章/);
  expect(markup).not.toMatch(/Copy link|复制链接/);
  device.dispose();
});

const themed = (path: string, html: string) => ({ path, type: "text/html", bytes: new TextEncoder().encode(html) });
const live = (title: string) => [
  themed(
    "home.html",
    `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1><img src="cover.jpg">{{#hasEvents}}{{#events}}<p>{{title}}</p><a href="{{&actionHref}}">{{actionLabel}}</a>{{/events}}{{/hasEvents}}</body></html>`,
  ),
  themed("post.html", '<html><body><img src="assets/portrait.png"><article>{{{post.bodyHtml}}}</article></body></html>'),
  themed("page.html", "<html><body>{{{page.bodyHtml}}}</body></html>"),
  themed("tag.html", "<html><body>{{#collection.posts}}{{title}}{{/collection.posts}}</body></html>"),
];
const pages = ["/home.html", "/page.html", "/post.html", "/tag.html"];
const read = (files: readonly { readonly path: string; readonly bytes: Uint8Array }[], path: string) =>
  new TextDecoder().decode(files.find((file) => file.path === path)?.bytes);

test("a four-file site keeps its live lists from preview through editing, publishing and the next revision", async () => {
  const device = start(garden, { me, residents: [me] });
  const model = device.model<GardenModel>("garden");
  const c = model.commands;
  await unwrapOutcome(c.takeName.run({ name: "alice" }));
  const files = [...live("First edition"), portrait, cover, { ...portrait, path: "unrelated.png" }];
  const { html } = await unwrapOutcome(c.previewStudio.run({ files }));
  expect(html).toContain("<p>Sample workshop</p>");
  expect(html).toContain("Read recap");
  expect(html).toContain('src="data:image/jpeg;base64,BAUG"');
  expect(html).not.toContain("{{");
  await unwrapOutcome(c.import.run({ format: "studio", files: [page("Old snapshot"), ...files] }));
  await model.changeStudio((cur) => applyStudioTextEdit(cur, { editId: "txt-h1-1", value: "Edited {{title}}" }));
  const studio = model.sources.studio.getSnapshot();
  const event = { id: "talk", title: "Real talk", date: "2026-12-20", startMs: 1, place: "", note: "", enabled: true };
  const inStudio = bakeStaticSite(studio, [event], [], { preview: true }).homeHtml;
  expect(inStudio).toContain("Real talk");
  expect(inStudio).not.toMatch(/Sample workshop|contenteditable="plaintext-only"[^>]*>Real talk/);
  const { draft } = await unwrapOutcome(c.studioDraft.run({ includeFiles: true }));
  expect(draft.files.map(({ path }) => path).sort()).toEqual(["/assets/portrait.png", "/cover.jpg", ...pages]);
  await unwrapOutcome(c.publish.run({ mode: "studio" }));
  const listed = device.records("site/index")[0]?.body?.files ?? {};
  expect(Object.keys(listed).sort()).toEqual(["/assets/portrait.png", "/cover.jpg", ...pages]);
  const home = read(draft.files, "/home.html");
  expect(home).toContain("Edited &#123;&#123;title}}");
  expect(home).toContain("{{#hasEvents}}{{#events}}<p>{{title}}</p>");
  expect(home).not.toMatch(/data-edit-id|Sample|Old snapshot/);
  await unwrapOutcome(c.import.run({ format: "studio", files: [page("Plain page")] }));
  await unwrapOutcome(c.publish.run({ mode: "studio" }));
  expect(Object.keys(device.records("site/index")[0]?.body?.files ?? {})).toEqual(["/index.html"]);
  device.dispose();
});

test("an uploaded four-file site can be edited and published again without losing its templates", async () => {
  const device = start(garden, { me, residents: [me] });
  const model = device.model<GardenModel>("garden");
  const c = model.commands;
  await unwrapOutcome(c.takeName.run({ name: "alice" }));
  await unwrapOutcome(c.import.run({ format: "static", files: [...live("Uploaded"), portrait, cover] }));
  const listed = () => Object.keys(device.records("site/index")[0]?.body?.files ?? {}).sort();
  expect(listed()).toEqual(["/assets/portrait.png", "/cover.jpg", ...pages]);
  await model.changeStudio((cur) => applyStudioTextEdit(cur, { editId: "txt-h1-1", value: "Corrected" }));
  await unwrapOutcome(c.publish.run({ mode: "studio" }));
  expect(listed()).toEqual(["/assets/portrait.png", "/cover.jpg", ...pages]);
  const { draft } = await unwrapOutcome(c.studioDraft.run({ includeFiles: true }));
  expect(read(draft.files, "/home.html")).toContain("<h1>Corrected</h1>");
  device.dispose();
});

test("typing in Studio is kept at once, so a field never falls back to its earlier text", async () => {
  const device = start(garden, { me, offline: true, hangHost: true });
  const model = device.model<GardenModel>("garden");
  await model.changeStudio((cur) => ({ ...cur, profile: { ...cur.profile, name: "A" } }));
  const field = { value: "Al" };
  void model.changeStudio((cur) => ({ ...cur, profile: { ...cur.profile, name: field.value } }));
  field.value = "A";
  expect(model.sources.studio.getSnapshot().profile.name).toBe("Al");
  device.dispose();
});

const outdated = {
  ...page(""),
  bytes: new TextEncoder().encode(
    '<!doctype html><html><head><title>Alice</title></head><body><main><h1>Alice</h1><section data-garden-portfolio="events" hidden><h2 data-collection-title></h2><template><button data-open><b data-title></b></button></template><div data-output></div></section></main></body></html>',
  ),
};

test("a page whose lists no longer update is refused with the reason until its owner updates the lists", async () => {
  const device = start(garden, { me, residents: [me] });
  const model = device.model<GardenModel>("garden");
  const c = model.commands;
  await unwrapOutcome(c.takeName.run({ name: "alice" }));
  const refusal = {
    ok: false,
    error: { messageKey: "This page’s event and article lists no longer update. Update the lists, then publish." },
  };
  expect(await c.import.run({ format: "static", files: [outdated] })).toMatchObject(refusal);
  await unwrapOutcome(c.import.run({ format: "studio", files: [outdated] }));
  expect(await c.publish.run({ mode: "studio" })).toMatchObject(refusal);
  expect(device.records("site/index")).toEqual([]);
  await model.changeStudio(upgradeStudioWithArticlesSection);
  await unwrapOutcome(c.publish.run({ mode: "studio" }));
  expect(Object.keys(device.records("site/index")[0]?.body?.files ?? {})).toEqual(["/home.html"]);
  const { draft } = await unwrapOutcome(c.studioDraft.run({ includeFiles: true }));
  expect(read(draft.files, "/home.html")).toContain("{{#events}}");
  device.dispose();
});

test("the events an owner hides or rewords are published with the site and survive an upload", async () => {
  const device = start(garden, { me, residents: [me, "did:zu:bob"] });
  const begins = Date.UTC(2027, 0, 2, 20);
  const event = (key: string, by: string, more = {}) =>
    device.seed(by, {
      type: "ev/event",
      key,
      to: "did:zu:city",
      body: { title: key, start: begins, end: begins + 1, tz: "Asia/Tokyo", place: "Hall", about: "", ...more },
    });
  event("walk", me);
  event("dinner", me);
  event("forum", "did:zu:bob", { agenda: [{ at: begins, title: "Opening", who: "Alice", by: me }] });
  event("elsewhere", "did:zu:bob");
  const model = device.model<GardenModel>("garden");
  const c = model.commands;
  await unwrapOutcome(c.takeName.run({ name: "alice" }));
  await model.openStudio();
  const listed = () => model.sources.garden.getSnapshot().hostedEvents;
  await vi.waitFor(() =>
    expect(
      listed()
        .map(({ title }) => title)
        .sort(),
    ).toEqual(["dinner", "forum", "walk"]),
  );
  expect(listed()[0]).toMatchObject({ date: "2027-01-03", place: "Hall", note: "", enabled: true });
  const [walk, dinner, forum] = ["walk", "dinner", "forum"].map((title) => listed().find((one) => one.title === title)?.id ?? "");
  await model.changeStudio((cur) => applyStudioTextEdit(cur, { bind: `event:${walk}:title`, value: "Dawn walk" }));
  await model.changeStudio((cur) => ({
    ...cur,
    eventOverrides: {
      ...cur.eventOverrides,
      [dinner ?? ""]: { enabled: false },
      [forum ?? ""]: { enabled: true, note: " Opening talk " },
    },
  }));
  const chosen = { [walk ?? ""]: { title: "Dawn walk" }, [dinner ?? ""]: { hidden: true }, [forum ?? ""]: { note: "Opening talk" } };
  await unwrapOutcome(c.publish.run({ mode: "studio" }));
  expect(device.records("site/index")[0]?.body?.events).toEqual(chosen);
  await unwrapOutcome(c.import.run({ format: "static", files: [...live("Uploaded"), portrait, cover] }));
  expect(device.records("site/index")[0]?.body?.events).toEqual(chosen);
  device.dispose();
});
