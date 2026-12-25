import { seatDid, seatInviteKey, seatKey, seatLock, unwrapOutcome } from "@pol/app-kit";
import { reading, start, type TestDevice } from "@pol/app-kit/testing";
import { INVITE_TYPE, sha256 } from "@pol/zu";
import { expect, test, vi } from "vitest";
import * as garden from "../src/index.ts";
import type { Draft, Garden, GardenModel, Named, Opened, Published, PublishResult, SiteFile, StudioGenerateInput } from "../src/model.ts";
import { NO_NAME } from "../src/site.ts";

const CITY = "did:zu:city";

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const driveGarden = (model: GardenModel) => {
  const c = model.commands;
  return {
    ...model,
    generateStudioSite: async (input: StudioGenerateInput): Promise<void> => void (await unwrapOutcome(c.generateStudio.run(input))),
    publishStudioSite: async (): Promise<PublishResult> => {
      const res = await unwrapOutcome(c.publish.run({ mode: "studio" }));
      return { status: res.status, ...(res.reason !== undefined ? { reason: res.reason } : {}) };
    },
    importStudioFiles: async (files: readonly SiteFile[]): Promise<void> =>
      void (await unwrapOutcome(c.import.run({ format: "studio", files }))),
    setFeatured: async (handles: readonly string[]): Promise<void> => void (await unwrapOutcome(c.setFeatured.run({ handles }))),
    keepStudioMedia: async (bytes: Uint8Array, mime: string) => {
      const stored = await unwrapOutcome(c.keepFile.run({ bytes, mime, studio: true }));
      return { path: stored.path ?? `/media/${stored.cid}`, cid: stored.cid, size: stored.size };
    },
    publish: async (): Promise<PublishResult> => {
      const res = await unwrapOutcome(c.publish.run({ mode: "garden" }));
      return { status: res.status, ...(res.reason !== undefined ? { reason: res.reason } : {}) };
    },
    unpublish: async (plot?: string): Promise<boolean> =>
      (await unwrapOutcome(c.unpublish.run(plot !== undefined ? { plot } : {}))).unpublished,
    reshow: async (id: string): Promise<void> => void (await unwrapOutcome(c.reshow.run({ id }))),
    showForm: async (kind: "garden" | "static"): Promise<void> => void (await unwrapOutcome(c.reshow.run({ kind }))),
    takeName: async (name: string): Promise<void> => void (await unwrapOutcome(c.takeName.run({ name }))),
    resolve: (name: string): Promise<Named> => unwrapOutcome(c.resolve.run({ name })),
    keep: async (bytes: Uint8Array, mime: string): Promise<string> => (await unwrapOutcome(c.keepFile.run({ bytes, mime }))).cid,
    fillCard: async (id: string, url: string, again?: boolean): Promise<void> =>
      void (await unwrapOutcome(c.fillCard.run({ id, url, ...(again !== undefined ? { again } : {}) }))),
    uploadSite: async (files: readonly SiteFile[], plot?: string): Promise<void> =>
      void (await unwrapOutcome(c.import.run({ format: "static", files, ...(plot !== undefined ? { plot } : {}) }))),
    seatSite: async (seat: string, files: readonly SiteFile[]): Promise<void> =>
      void (await unwrapOutcome(c.import.run({ format: "static", seat, files }))),
    seatCard: async (seat: string, name: string): Promise<void> => void (await unwrapOutcome(c.setCard.run({ seat, name }))),
    open: (name: string, version?: string): Promise<Opened> =>
      unwrapOutcome(c.open.run({ name, ...(version !== undefined ? { version } : {}) })),
  };
};

const modelOf = async (device: TestDevice) => {
  await settle();
  return driveGarden(device.model<GardenModel>("garden"));
};
const draftOf = (model: GardenModel): Draft => model.sources.draft.getSnapshot();
const gardenNow = (model: GardenModel): Garden => model.sources.garden.getSnapshot();

const writeHome = (model: GardenModel, text: string): Promise<void> =>
  model.change(
    (d: Draft) => {
      const home = d.pages[d.root];
      if (!home) return d;
      let done = false;
      const blocks = home.blocks.map((b) => {
        if (done || b.type !== "paragraph") return b;
        done = true;
        return { ...b, content: [{ text }] };
      });
      return { ...d, pages: { ...d.pages, [d.root]: { ...home, blocks } } };
    },
    `text:${draftOf(model).root}`,
  );
const named = async (device: TestDevice, name = "ada"): Promise<void> => {
  await unwrapOutcome(device.model<GardenModel>("garden").commands.takeName.run({ name }));
  await settle();
};
const viewOf = (model: GardenModel, did: string) => {
  const view = gardenNow(model).people.get(did);
  if (!view) throw new Error(`no garden of ${did}`);
  return view;
};
const firstText = (model: GardenModel): unknown =>
  draftOf(model).pages[draftOf(model).root]?.blocks.find((b) => b.type === "paragraph")?.content;

test("a new site is V0.2's template, kept on this device only, and nothing is signed until the person publishes", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  device.seed("did:zu:ada", { type: "site/card", key: "card", to: CITY, body: { name: "阿达", bio: "种豆子。", links: [] } });
  const model = await modelOf(device);
  const d = draftOf(model);
  const home = d.pages[d.root];
  expect(home?.blocks.map((b) => b.type)).toEqual(["heading", "paragraph", "heading", "paragraph", "pageLink", "paragraph"]);
  expect(home?.blocks[0]?.content).toEqual([{ text: "阿达" }]);
  expect(Object.values(d.pages).map((p) => p.title)).toContain("关于");
  expect(gardenNow(model).read).toBe(true);
  expect(gardenNow(model).pub).toBeNull();
  expect(gardenNow(model).shown).toEqual({ kind: "", off: false, hidden: null });

  await writeHome(model, "第一段。");
  await settle();
  expect(draftOf(model).rev).toBe(1);
  expect([...device.kept.keys()].some((k) => k.startsWith("garden/draft"))).toBe(true);
  expect(device.records()).toHaveLength(1);

  expect(await model.undo()).toBe(true);
  expect(firstText(model)).toEqual([{ text: "种豆子。" }]);
  expect(await model.redo()).toBe(true);
  expect(firstText(model)).toEqual([{ text: "第一段。" }]);
});

test("the draft comes back from this device when the app opens again", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const model = await modelOf(device);
  await writeHome(model, "留在本机。");
  await settle();
  const kept = [...device.kept].find(([k]) => k.startsWith("garden/draft"))?.[1];

  garden.apply(device.ctx as never);
  const reopened = await modelOf(device);
  expect(kept).toBeDefined();
  expect(firstText(reopened)).toEqual([{ text: "留在本机。" }]);
});

test("a studio edit made while the app is still opening lands on the studio kept on this device, not on the template", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const model = await modelOf(device);
  await model.changeStudio((s) => ({ ...s, profile: { ...s.profile, tagline: "imported page" } }));
  await settle();

  garden.apply(device.ctx as never);
  const reopened = device.model<GardenModel>("garden");
  await reopened.changeStudio((s) => ({ ...s, profile: { ...s.profile, name: "Dr. Kim Lye" } }));
  await settle();
  expect(reopened.sources.studio.getSnapshot().profile).toMatchObject({ name: "Dr. Kim Lye", tagline: "imported page" });
});

test("a page is drafted, published, edited and published again, then taken down", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const model = await modelOf(device);
  await named(device);
  await writeHome(model, "第一段。");
  expect(gardenNow(model).cardChanged).toBe(true);

  expect(await model.publish()).toEqual({ status: "done" });
  const pages = device.records("site/page");
  expect(pages).toHaveLength(2);
  const home = pages.find((p) => p.header.key === draftOf(model).root);
  expect(home?.body).toMatchObject({ title: "ada", home: true, pageTitle: "", order: 0 });
  expect(String(home?.body?.text)).toContain("第一段。");
  expect(Array.isArray(home?.body?.blocks)).toBe(true);
  const [index] = device.records("site/index");
  expect(index?.header).toMatchObject({ by: "did:zu:ada", key: "site", to: CITY });
  expect(index?.body).toMatchObject({ kind: "garden", root: draftOf(model).root });
  expect(device.records("site/card")[0]?.body).toMatchObject({ name: "ada", bio: "" });

  const pub = gardenNow(model).pub as Published;
  expect(pub.id).toBe(draftOf(model).based);
  expect(draftOf(model).pubRev).toBe(draftOf(model).rev);
  expect(pub.pages[pub.root]?.blocks.some((b) => b.content?.[0]?.text === "第一段。")).toBe(true);
  expect(gardenNow(model).shown.kind).toBe("garden");
  expect(gardenNow(model).cardChanged).toBe(false);

  device.tick(60_000);
  await writeHome(model, "改过的一段。");
  expect(draftOf(model).rev).toBeGreaterThan(draftOf(model).pubRev ?? 0);
  await model.publish();
  expect(device.records("site/index")).toHaveLength(1);
  expect(gardenNow(model).versions.map((v) => v.off)).toEqual([false, false]);
  expect(String(device.records("site/page").find((p) => p.header.key === draftOf(model).root)?.body?.text)).toContain("改过的一段。");

  await model.change((d) => {
    const root = d.pages[d.root];
    if (!root) return d;
    return { ...d, pages: { ...d.pages, [d.root]: { ...root, blocks: root.blocks.filter((b) => b.type !== "pageLink") } } };
  });
  expect(Object.keys(draftOf(model).pages)).toEqual([draftOf(model).root]);
  device.tick(60_000);
  await model.publish();
  expect(device.records("site/page").map((p) => p.header.key)).toEqual([draftOf(model).root]);

  expect(await model.unpublish()).toBe(true);
  expect(device.records("site/page")).toHaveLength(0);
  expect(device.records("site/index")[0]?.body).toMatchObject({ off: true });
  expect(gardenNow(model).shown).toMatchObject({ kind: "", off: true });
  expect(viewOf(model, gardenNow(model).me).site?.off).toBeFalsy();
  expect(gardenNow(model).versions[0]?.off).toBe(true);

  const hidden = gardenNow(model).shown.hidden;
  if (!hidden) throw new Error("no version to show again");
  await model.reshow(hidden.id);
  expect(gardenNow(model).shown.kind).toBe("garden");
  expect(device.records("site/page").map((p) => p.header.key)).toEqual([draftOf(model).root]);
});

test("a version from the history comes back into the draft, and clearing the draft goes back to what is published", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const model = await modelOf(device);
  await named(device);
  await writeHome(model, "第一版。");
  await model.publish();
  const first = gardenNow(model).pub?.id ?? "";
  device.tick(60_000);
  await writeHome(model, "第二版。");
  await model.publish();

  expect(await model.useVersion(first)).toBe(true);
  const text = JSON.stringify(draftOf(model).pages[draftOf(model).root]);
  expect(text).toContain("第一版。");
  expect(draftOf(model).rev).toBeGreaterThan(draftOf(model).pubRev ?? 0);

  await model.clearDraft();
  expect(JSON.stringify(draftOf(model).pages[draftOf(model).root])).toContain("第二版。");
});

test("the card: the name and the bio, a drawn avatar, signed with the site when they changed", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const model = await modelOf(device);
  await named(device);
  await model.change((d) => ({ ...d, profile: { name: "阿达", bio: "种豆子。" } }));
  await model.change((d) => ({ ...d, card: { avatar: { style: "notionists", seed: "beans1" } } }));
  expect(gardenNow(model).cardChanged).toBe(true);
  await model.publish();
  expect(device.records("site/card")[0]?.body).toEqual({
    name: "阿达",
    bio: "种豆子。",
    links: [],
    avatar: { style: "notionists", seed: "beans1" },
  });
  expect(viewOf(model, gardenNow(model).me).card?.body.name).toBe("阿达");
  expect(gardenNow(model).pub?.name).toBe("阿达");
  device.tick(1000);
  await model.publish();
  expect(device.records("site/card")).toHaveLength(1);
});

test("a non-resident visitor with a claimed @name can publish within their quota, and a site over the host quota is refused in the person's words", async () => {
  const visitor = start(garden, { me: "did:zu:eve", resident: false, residents: [] });
  const outside = await modelOf(visitor);
  expect(gardenNow(outside).hosted).toBe(true);
  await outside.takeName("eve");
  await writeHome(outside, "访客的页面。");
  expect(await outside.publish()).toEqual({ status: "done" });
  expect(gardenNow(outside).exhibits.map((e) => e.handle)).toEqual(["eve"]);
  expect(gardenNow(outside).exhibits[0]?.resident).toBe(false);

  const device = start(garden, { me: "did:zu:ada" });
  const ctx = device.ctx as unknown as { garden: { mine: () => Promise<unknown> } };
  ctx.garden.mine = async () => ({ did: "did:zu:ada", name: "ada", used: 200_000_000, quota: 200_000_000, resident: true });
  const model = await modelOf(device);
  expect(gardenNow(model).handle).toBe("ada");
  expect(gardenNow(model).space).toEqual({ used: 200_000_000, quota: 200_000_000, resident: true });
  await expect(model.publish()).rejects.toThrow("Not enough storage. This server gives you 190 MB.");
  expect(device.records("site/page")).toHaveLength(0);
  expect(gardenNow(model).busy).toBe(false);
});

test("written with no way to the city, the site is published at once and says it waits; once the city has it, it says nothing", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const model = await modelOf(device);
  await named(device);
  device.online(false);
  await writeHome(model, "断网时写的。");
  expect(await model.publish()).toEqual({ status: "done" });
  expect(device.records("site/index")[0]?.pending).toBe(true);
  expect(gardenNow(model).pub?.pending).toBe(true);
  expect(gardenNow(model).sent.has(gardenNow(model).pub?.id ?? "")).toBe(true);

  device.online(true);
  await settle();
  expect(gardenNow(model).pub?.pending).toBe(false);
});

const PNG_URL = "data:image/png;base64,iVBORw0KGgo=";
const addPicture = (model: GardenModel): Promise<void> =>
  model.change((d) => {
    const home = d.pages[d.root];
    if (!home) return d;
    const image = { id: "pic1", type: "image", props: { src: PNG_URL, w: 4, h: 3, caption: "豆田" } };
    return { ...d, pages: { ...d.pages, [d.root]: { ...home, blocks: [image, ...home.blocks] } } };
  });

test("a picture is kept through the file service when the site is published: the version lists it with its blob reference", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const model = await modelOf(device);
  await named(device);
  await addPicture(model);
  expect(await model.publish()).toEqual({ status: "done" });
  const [cid, file] = [...device.files][0] ?? [];
  expect(file?.type).toBe("image/png");
  const index = device.records("site/index")[0]?.body as { files: Record<string, { hash: string; blob: { $type: string } }> };
  expect(index.files[`/media/${cid}`]).toMatchObject({
    hash: cid,
    mime: "image/png",
    size: 8,
    blob: { $type: "blob", mime: "image/png", size: 8 },
  });
  const homeRecord = device.records("site/page").find((r) => (r.body as { home?: boolean }).home);
  const home = (homeRecord?.body ?? { blocks: [] }) as { blocks: { props?: object }[] };
  expect(home.blocks[0]?.props).toMatchObject({ media: cid, w: 4, h: 3, caption: "豆田" });
  expect(draftOf(model).pages[draftOf(model).root]?.blocks[0]?.props).toMatchObject({ media: cid });
  expect(gardenNow(model).pub?.files[`/media/${cid}`]).toMatchObject({ hash: cid, mime: "image/png" });
  expect(gardenNow(model).types.get(cid as string)).toBe("image/png");
  await writeHome(model, "又一段。");
  await model.publish();
  const again = device.records("site/index")[0]?.body as { files: Record<string, { blob?: unknown }> };
  expect(again.files[`/media/${cid}`]?.blob).toBeDefined();
});

test("offline, the picture is kept with the site: both wait, and the version says so until the city has them", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const model = await modelOf(device);
  await named(device);
  device.online(false);
  await addPicture(model);
  expect(await model.publish()).toEqual({ status: "done" });
  expect([...device.files.values()].map((f) => f.state)).toEqual(["pending"]);
  expect(gardenNow(model).pub?.pending).toBe(true);
  device.online(true);
  await settle();
  expect([...device.files.values()].map((f) => f.state)).toEqual(["sent"]);
  expect(gardenNow(model).pub?.pending).toBe(false);
});

test("an avatar picture of the person's own goes with the card, its blob reference with it, and card links are saved", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const model = await modelOf(device);
  await named(device);
  const hash = await model.keep(new Uint8Array([9, 9, 9]), "image/webp");
  await model.change((d) => ({
    ...d,
    card: { avatar: { file: { hash, mime: "image/webp", size: 3 } }, links: [{ label: "GitHub", url: "https://github.com/ada" }] },
  }));
  await model.publish();
  const card = device.records("site/card")[0]?.body as {
    avatar: { file: { hash: string; blob: { mime: string } } };
    links: { label: string; url: string }[];
  };
  expect(card.avatar.file).toMatchObject({ hash, mime: "image/webp", size: 3, blob: { $type: "blob", mime: "image/webp" } });
  expect(card.links).toEqual([{ label: "GitHub", url: "https://github.com/ada" }]);
});

test("a bookmark's card comes from the city's link service; an uploaded static site is stored in ctx.files and hung in the exhibition hall", async () => {
  const link = async () => ({
    url: "https://example.org/a",
    kind: "page",
    title: "Beans",
    desc: "How to grow them",
    site: "Example",
    image: "",
  });
  const device = start(garden, { me: "did:zu:ada", services: { link } });
  const model = await modelOf(device);
  expect(gardenNow(model).canLook).toBe(true);
  await model.change((d) => {
    const home = d.pages[d.root];
    if (!home) return d;
    const mark = { id: "bm1", type: "bookmark", props: { url: "https://example.org/a", title: "" } };
    return { ...d, pages: { ...d.pages, [d.root]: { ...home, blocks: [mark, ...home.blocks] } } };
  });
  await model.fillCard("bm1", "https://example.org/a");
  expect(device.calls).toEqual([{ service: "link", call: "card", input: { url: "https://example.org/a" } }]);
  expect(draftOf(model).pages[draftOf(model).root]?.blocks[0]?.props).toMatchObject({
    title: "Beans",
    desc: "How to grow them",
    site: "Example",
  });
  expect(gardenNow(model).looking.has("bm1")).toBe(false);
  await expect(model.imageFrom("https://example.org/a.png")).rejects.toThrow("pictures are not fetched from links yet");

  await expect(model.uploadSite([{ path: "/index.html", bytes: new Uint8Array([60]), type: "text/html" }])).rejects.toThrow(NO_NAME);
  await named(device, "ada");
  await expect(model.uploadSite([{ path: "/about.html", bytes: new Uint8Array([60]), type: "text/html" }])).rejects.toThrow(
    "The top folder needs an index.html file.",
  );

  const htmlBytes = new TextEncoder().encode("<!doctype html><h1>Ada Static</h1>");
  const cssBytes = new TextEncoder().encode("body { color: #111; }");
  await model.uploadSite([
    { path: "/index.html", bytes: htmlBytes, type: "text/html" },
    { path: "/style.css", bytes: cssBytes, type: "text/css" },
  ]);
  expect(gardenNow(model).shown).toMatchObject({ kind: "static", off: false });
  expect(gardenNow(model).uploads).toHaveLength(1);
  expect(gardenNow(model).exhibits).toHaveLength(1);
  expect(gardenNow(model).exhibits[0]).toMatchObject({
    handle: "ada",
    kind: "static",
    uploadSrc: "/.well-known/pol-garden/site/ada/",
  });
  const opened = await model.open("ada");
  expect(opened.upload).toEqual({
    src: "/.well-known/pol-garden/site/ada/",
    name: "ada",
    paths: ["/index.html", "/style.css"],
  });

  await model.unpublish();
  expect(gardenNow(model).exhibits).toHaveLength(0);
  await model.showForm("static");
  expect(gardenNow(model).shown.kind).toBe("static");
  expect(gardenNow(model).exhibits).toHaveLength(1);

  device.serve("link", undefined);
  await model.load();
  expect(gardenNow(model).canLook).toBe(false);
});

test("exhibits only include authors with an active published site, never card-only records", async () => {
  const bob = start(garden, { me: "did:zu:bob", residents: ["did:zu:ada", "did:zu:bob", "did:zu:carl"] });
  bob.seed("did:zu:carl", { type: "site/card", key: "card", to: CITY, body: { name: "卡尔", bio: "还没发页", links: [] } });
  bob.seed("did:zu:carl", { type: "garden/name", key: "carl", to: CITY, body: {} });
  bob.seed("did:zu:ada", { type: "garden/name", key: "ada", to: CITY, body: {} });
  bob.seed("did:zu:ada", { type: "site/card", key: "card", to: CITY, body: { name: "阿达", bio: "种豆子", links: [] } });
  bob.seed("did:zu:ada", {
    type: "site/page",
    key: "home",
    to: CITY,
    body: { title: "阿达", text: "你好", blocks: [{ id: "b1", type: "paragraph", content: [{ text: "你好" }] }], home: true, order: 0 },
  });
  bob.seed("did:zu:ada", {
    type: "site/index",
    key: "site",
    to: CITY,
    body: { kind: "garden", root: "home", pages: ["home"], cids: [""] },
  });
  const reader = await modelOf(bob);
  expect(gardenNow(reader).exhibits.map((e) => e.handle)).toEqual(["ada"]);
});

test("the reader opens a site by its owner's name, as a visitor's page at /@name draws it", async () => {
  const device = start(garden, { me: "did:zu:ada", residents: ["did:zu:ada"] });
  const model = await modelOf(device);
  expect(await model.open("ada")).toEqual({ owner: undefined, site: null });
  await named(device);
  await model.change((d) => ({ ...d, profile: { name: "阿达", bio: "" } }));
  await addPicture(model);
  await model.publish();
  const got = await model.open("ada");
  expect(got.owner).toBe("did:zu:ada");
  const site = got.site as Published;
  expect(site.name).toBe("阿达");
  expect(Object.values(site.files).map((f) => f.mime)).toEqual(["image/png"]);
});

test("someone's garden is read from what they signed, and a name leads to them", async () => {
  const device = start(garden, { me: "did:zu:ada", residents: ["did:zu:ada", "did:zu:bob"] });
  const model = await modelOf(device);
  await named(device);
  await model.change((d) => ({ ...d, profile: { name: "阿达", bio: "" } }));
  await model.publish();

  const bob = start(garden, { me: "did:zu:bob", residents: ["did:zu:ada", "did:zu:bob"] });
  for (const { header, body } of device.records()) {
    bob.seed(header.by, { type: header.type, key: header.key, to: header.to ?? CITY, at: Number(header.at), body: body ?? {} });
  }
  bob.seed("did:zu:mallory", { type: "site/index", key: "site", to: CITY, body: { kind: "garden", root: "x", pages: ["x"], cids: [""] } });
  const reader = await modelOf(bob);
  const ada = viewOf(reader, "did:zu:ada");
  expect(ada.status).toBe("ok");
  expect(ada.site && !ada.site.off && ada.site.name).toBe("阿达");
  expect(ada.plots.get("")).toBe("garden");
  expect(viewOf(reader, "did:zu:mallory").site).toBeNull();
  expect(await reader.resolve("nobody")).toEqual({ kind: "", id: "" });
});

test("a site the city keeps from V0.2 is read from the city's readings of the site's records, and of no other class", async () => {
  const device = start(garden, { me: "did:zu:ada", residents: ["did:zu:ada"] });
  const model = await modelOf(device);
  await named(device);
  await model.change((d) => ({ ...d, profile: { name: "阿达", bio: "" } }));
  await model.publish();

  const old = "a".repeat(64);
  const bob = start(garden, { me: "did:zu:bob", residents: ["did:zu:bob"] });
  let n = 0;
  for (const { header, body } of device.records()) {
    if (!header.type.startsWith("site/")) continue;
    const id = `r${n++}`;
    const at = Number(header.at);
    bob.seed(
      CITY,
      reading({
        type: header.type,
        key: `as-${id}`,
        to: CITY,
        at,
        as: header.key,
        author: old,
        body: { ...body, v02: { id, at } },
        from: [id],
      }),
    );
  }
  expect(n).toBeGreaterThanOrEqual(3);
  const reader = await modelOf(bob);
  const kept = viewOf(reader, `did:v02:${old}`);
  expect(kept.status).toBe("ok");
  expect(kept.site && !kept.site.off && kept.site.name).toBe("阿达");
  expect(
    bob.queries
      .map((q) => q.type)
      .filter((t): t is string => t !== undefined)
      .sort(),
  ).toEqual(["city/invite", "garden/*", "seat/assign", "seat/claim", "seat/release", "seat/withdraw", "site/*", "v02/link"]);
});

test("a theme is kept as chosen and cleaned when it is signed: a retired one reads as polis, unreadable text is made readable", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const model = await modelOf(device);
  await named(device);
  await model.change((d) => ({
    ...d,
    style: { theme: "neon", colors: { bg: "#000000", ink: "#111111", accent: "not a colour" }, font: "kai" },
  }));
  expect(draftOf(model).style.theme).toBe("neon");
  await model.publish();
  expect(device.records("site/index")[0]?.body?.style).toEqual({ theme: "polis", colors: { bg: "#000000", ink: "#ffffff" }, font: "kai" });
  expect(gardenNow(model).pub?.style.theme).toBe("polis");
});

test("an imported draft replaces this one, and undo brings this one back; what is not a draft is refused", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const model = await modelOf(device);
  const mine = draftOf(model);
  const imported: Draft = {
    ...mine,
    root: "home",
    pages: { home: { title: "", blocks: [{ id: "p1", type: "paragraph", content: [{ text: "导入的。" }] }] } },
  };
  await model.swapIn(imported);
  expect(firstText(model)).toEqual([{ text: "导入的。" }]);
  expect(await model.undo()).toBe(true);
  expect(draftOf(model).root).toBe(mine.root);
  await expect(model.swapIn({ v: 9 })).rejects.toThrow("Can’t read this file.");
});

test("the guided tour is shown once on each device, and again when asked", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const model = await modelOf(device);
  expect(model.sources.guide.getSnapshot()).toBe("editor upload");
  await model.finishGuide("editor");
  expect(model.sources.guide.getSnapshot()).toBe("upload");
  await model.setPref("folded", ["b1"]);
  garden.apply(device.ctx as never);
  const again = await modelOf(device);
  expect(again.sources.guide.getSnapshot()).toBe("upload");
  expect(gardenNow(again).pref.folded).toEqual(["b1"]);
  await again.startGuide();
  expect(again.sources.guide.getSnapshot()).toBe("editor upload");
});

test("another device's publish is taken up by a draft that has not changed here", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const model = await modelOf(device);
  await named(device);
  await writeHome(model, "这台设备写的。");
  await model.publish();
  const id = gardenNow(model).pub?.id ?? "";
  device.tick(60_000);
  const root = draftOf(model).root;
  device.seed("did:zu:ada", {
    type: "site/page",
    key: root,
    to: CITY,
    body: {
      title: "花园",
      text: "别处写的。",
      blocks: [{ id: "x1", type: "paragraph", content: [{ text: "别处写的。" }] }],
      pageTitle: "",
      home: true,
      order: 0,
    },
  });
  device.seed("did:zu:ada", { type: "site/index", key: "site", to: CITY, body: { kind: "garden", root, pages: [root], cids: [""] } });
  device.online(true);
  await settle();
  expect(gardenNow(model).pub?.id).not.toBe(id);
  expect(firstText(model)).toEqual([{ text: "别处写的。" }]);
  expect(draftOf(model).based).toBe(gardenNow(model).pub?.id);
});

test("a person with no name in the city publishes nothing: the site's address is the name, taken first; the card never carries a stand-in", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const model = await modelOf(device);
  await writeHome(model, "第一段。");
  expect(gardenNow(model).handle).toBe("");
  expect(gardenNow(model).cardChanged).toBe(false);
  await expect(model.publish()).rejects.toThrow(NO_NAME);
  expect(device.records()).toHaveLength(0);

  await expect(model.takeName("Not A Name")).rejects.toThrow();
  expect(device.records()).toHaveLength(0);
  await model.takeName("ada");
  expect(gardenNow(model).handle).toBe("ada");
  expect(await model.publish()).toEqual({ status: "done" });
  expect(device.records("site/card")[0]?.body).toMatchObject({ name: "ada" });
  expect(JSON.stringify(device.records())).not.toContain("花园");
});

test("while the city's host cannot be asked, the person's name is the one this device holds their record of: they still publish", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  await modelOf(device);
  await named(device);
  device.online(false);
  const ctx = device.ctx as unknown as { garden: { mine: () => Promise<unknown> } };
  ctx.garden.mine = async () => {
    throw new Error("offline");
  };
  garden.apply(device.ctx as never);
  const model = await modelOf(device);
  expect(gardenNow(model).handle).toBe("ada");
  await writeHome(model, "断网时写的。");
  expect(await model.publish()).toEqual({ status: "done" });
  expect(device.records("site/index")[0]?.pending).toBe(true);
});

test("a new site's words come in the person's language once the view gives them; a draft the person changed keeps its own", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const model = await modelOf(device);
  const titles = (): string[] => Object.values(draftOf(model).pages).map((p) => p.title);
  expect(titles()).toContain("关于");
  await model.templateWords({ doing: "最近在做", about: "關於" });
  expect(titles()).toContain("關於");
  expect(JSON.stringify(draftOf(model).pages[draftOf(model).root])).toContain("最近在做");
  await writeHome(model, "我的字。");
  await model.templateWords({ doing: "Doing", about: "About" });
  expect(titles()).toContain("關於");
  expect(firstText(model)).toEqual([{ text: "我的字。" }]);
});

test("the reader says at once that what is not a name names no one, without asking the city's host", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const model = await modelOf(device);
  const ctx = device.ctx as unknown as { garden: { find: (name: string) => Promise<string | undefined> } };
  ctx.garden.find = async () => {
    throw new Error("the host was asked");
  };
  expect(await model.commands.open.run({ name: "" })).toMatchObject({ ok: false, error: { code: "invalid" } });
  expect(await model.open("did:zu:ada")).toEqual({ owner: undefined, site: null });
});

test("exhibition hall and /@name resolve immediately from local records even while the city's host stalls", async () => {
  const device = start(garden, { me: "did:zu:ada", residents: ["did:zu:ada"] });
  const ctx = device.ctx as unknown as {
    garden: { mine: () => Promise<unknown>; find: (name: string) => Promise<string | undefined> };
  };
  let askedFind = 0;
  ctx.garden.mine = () => new Promise(() => {});
  ctx.garden.find = async () => {
    askedFind += 1;
    throw new Error("host stalled");
  };
  device.seed("did:zu:ada", { type: "garden/name", key: "ada", to: CITY, body: {} });
  device.seed("did:zu:ada", { type: "site/card", key: "card", to: CITY, body: { name: "阿达", bio: "本地优先", links: [] } });
  device.seed("did:zu:ada", {
    type: "site/page",
    key: "home",
    to: CITY,
    body: { title: "阿达", text: "秒开。", blocks: [{ id: "b1", type: "paragraph", content: [{ text: "秒开。" }] }], home: true, order: 0 },
  });
  device.seed("did:zu:ada", { type: "site/index", key: "site", to: CITY, body: { kind: "garden", root: "home", pages: ["home"] } });

  const model = await modelOf(device);
  expect(gardenNow(model).read).toBe(true);
  expect(gardenNow(model).exhibits.map((e) => e.handle)).toEqual(["ada"]);

  const opened = await model.open("ada");
  expect(opened.owner).toBe("did:zu:ada");
  expect(opened.site && !opened.site.off ? opened.site.name : "").toBe("阿达");
  expect(askedFind).toBe(0);
});

test("with a completely hung dead host (hangHost), draft recovery, publish, unpublish, reshow, and uploadSite all finish locally without hanging", async () => {
  const device = start(garden, { me: "did:zu:ada", residents: ["did:zu:ada"], offline: true, hangHost: true });
  device.seed("did:zu:ada", { type: "garden/name", key: "ada", to: CITY, body: {} });
  const initial = await modelOf(device);
  await writeHome(initial, "死主机草稿。");
  await settle();

  garden.apply(device.ctx as never);
  const model = await modelOf(device);
  expect(gardenNow(model).read).toBe(true);
  expect(gardenNow(model).handle).toBe("ada");
  expect(firstText(model)).toEqual([{ text: "死主机草稿。" }]);

  expect(await model.publish()).toEqual({ status: "done" });
  expect(gardenNow(model).pub?.pending).toBe(true);
  expect(gardenNow(model).exhibits.map((e) => e.handle)).toEqual(["ada"]);

  expect(await model.unpublish()).toBe(true);
  expect(gardenNow(model).shown.off).toBe(true);

  const hidden = gardenNow(model).shown.hidden;
  if (!hidden) throw new Error("missing hidden version");
  await model.reshow(hidden.id);
  expect(gardenNow(model).shown.kind).toBe("garden");

  const html = new TextEncoder().encode("<!doctype html><h1>Offline</h1>");
  await model.uploadSite([{ path: "/index.html", bytes: html, type: "text/html" }]);
  expect(gardenNow(model).shown.kind).toBe("static");
});

test("a reading again after records changed reads this device alone, and a snapshot that did not change keeps its reference", async () => {
  const device = start(garden, { me: "did:zu:ada", residents: ["did:zu:ada", "did:zu:bob"] });
  const model = await modelOf(device);
  const ctx = device.ctx as unknown as { city: { refresh: () => Promise<unknown> }; garden: { mine: () => Promise<unknown> } };
  const refresh = vi.spyOn(ctx.city, "refresh");
  const mine = vi.spyOn(ctx.garden, "mine");
  const before = gardenNow(model);
  device.seed("did:zu:bob", { type: "site/card", key: "card", to: CITY, body: { name: "鲍勃", bio: "", links: [] } });
  device.online(true);
  await settle();
  expect(viewOf(model, "did:zu:bob").card?.body.name).toBe("鲍勃");
  expect(refresh).not.toHaveBeenCalled();
  expect(mine).not.toHaveBeenCalled();
  expect(gardenNow(model).versions).toBe(before.versions);
  expect(gardenNow(model).shown).toEqual(before.shown);
  const now = gardenNow(model);
  await model.load();
  expect(gardenNow(model)).toBe(now);
});

test("AI static studio drafts offline, folds hosted events, supports immer undo/redo, and bakes static index + article subpages", async () => {
  const device = start(garden, { me: "did:zu:ada", residents: ["did:zu:ada"] });
  device.seed("did:zu:ada", {
    type: "ev/event",
    key: "ev-sound",
    to: CITY,
    body: {
      title: "声音田野工作坊",
      start: 1_796_500_000_000,
      end: 1_796_507_200_000,
      place: "4Seas 庭院",
      about: "录下清迈清晨",
    },
  });
  const model = await modelOf(device);
  await named(device, "ada");
  device.online(false);
  await model.openStudio();
  await settle();

  expect(gardenNow(model).hostedEvents.map((e) => e.title)).toEqual(["声音田野工作坊"]);

  await model.changeStudio((s) => ({
    ...s,
    profile: { ...s.profile, name: "阿达", tagline: "离线直接改字" },
    curations: [{ id: "cur-1", title: "清迈阅读单", note: "六篇好文", enabled: true, items: [] }],
  }));
  expect(model.sources.studio.getSnapshot().profile.tagline).toBe("离线直接改字");
  expect(await model.studioUndo()).toBe(true);
  expect(model.sources.studio.getSnapshot().profile.tagline).not.toBe("离线直接改字");
  expect(await model.studioRedo()).toBe(true);
  expect(model.sources.studio.getSnapshot().profile.tagline).toBe("离线直接改字");

  await model.generateStudioSite({ prompt: "我是林清禾，在清迈研究声音田野与社区电台。想要大海和太阳倒影的感觉" });
  expect(model.sources.studio.getSnapshot().styleId).toBe("horizon");
  expect(model.sources.studio.getSnapshot().profile.name).toBe("林清禾");

  const media = await model.keepStudioMedia(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), "image/png");
  expect(media.path).toMatch(/^\/media\/.+\.png$/);
  expect(gardenNow(model).studioMediaUrls[media.path]).toContain("data:image/png;base64,");
  await model.changeStudio((s) => ({
    ...s,
    articles: [
      {
        id: "art-field",
        slug: "field-notes",
        date: "2026-12-03",
        title: "田野笔记",
        summary: "",
        html: `<p><img src="${media.path}"></p>`,
        enabled: true,
      },
    ],
  }));

  const res = await model.publishStudioSite();
  expect(res).toEqual({ status: "done" });
  expect(gardenNow(model).shown.kind).toBe("static");
  const [index] = device.records("site/index");
  expect(index?.body).toMatchObject({
    kind: "static",
    coverFocal: { x: 50, y: 38 },
    coverSnap: { bg: "#182734", headline: "林清禾" },
  });
  const files = (index?.body?.files ?? {}) as Record<string, unknown>;
  expect(Object.keys(files).sort()).toEqual(["/field-notes/index.html", "/home.html", media.path].sort());
  expect(device.records("site/page")).toHaveLength(1);
  expect(device.records("site/curation")).toHaveLength(1);
});

test("setFeatured refuses non-office residents and orders featured exhibits first when signed by a coordinator", async () => {
  const resDevice = start(garden, { me: "did:zu:bob", residents: ["did:zu:bob"] });
  const resModel = await modelOf(resDevice);
  await expect(resModel.setFeatured(["ada"])).rejects.toThrow("Only coordinators or curators can feature gardens");

  const coordDevice = start(garden, {
    me: "did:zu:coord",
    residents: ["did:zu:coord", "did:zu:ada", "did:zu:eve"],
    roles: ["coordinator"],
  });
  coordDevice.seed(CITY, {
    type: "city/role",
    key: "r-coord",
    to: CITY,
    body: { who: "did:zu:coord", kind: "coordinator", ok: true },
  });
  coordDevice.seed("did:zu:ada", { type: "garden/name", key: "ada", to: CITY, body: {} });
  coordDevice.seed("did:zu:ada", {
    type: "site/index",
    key: "site",
    to: CITY,
    at: 100,
    body: { kind: "static", files: {} },
  });
  coordDevice.seed("did:zu:eve", { type: "garden/name", key: "eve", to: CITY, body: {} });
  coordDevice.seed("did:zu:eve", {
    type: "site/index",
    key: "site",
    to: CITY,
    at: 500,
    body: { kind: "static", files: {} },
  });

  const coordModel = await modelOf(coordDevice);
  expect(gardenNow(coordModel).exhibits.map((e) => e.handle)).toEqual(["eve", "ada"]);
  await coordModel.setFeatured(["ada"]);
  await settle();
  expect(gardenNow(coordModel).exhibits.map((e) => e.handle)).toEqual(["ada", "eve"]);
  expect(gardenNow(coordModel).exhibits[0]?.featured).toBe(true);
});

test("hostedEvents excludes events handed off via ev/hosts or imported from Social Layer, and includes sola/account linked events", async () => {
  const device = start(garden, {
    me: "did:zu:ada",
    residents: ["did:zu:ada", "did:zu:bob"],
    roles: ["curator"],
  });
  device.seed("did:zu:ada", {
    type: "ev/event",
    key: "ev-mine",
    to: CITY,
    body: { title: "我自己的活动", start: 1_796_500_000_000, end: 1_796_507_200_000, place: "4Seas", about: "" },
  });
  device.seed("did:zu:ada", {
    type: "ev/event",
    key: "ev-proxy",
    to: CITY,
    body: { title: "帮别人建的活动", start: 1_796_600_000_000, end: 1_796_607_200_000, place: "4Seas", about: "" },
  });
  device.seed("did:zu:ada", {
    type: "ev/hosts",
    key: "did:zu:ada~ev-proxy",
    to: CITY,
    body: { hosts: ["did:zu:bob"] },
  });
  device.seed("did:zu:ada", {
    type: "ev/event",
    key: "sola-other",
    to: CITY,
    body: {
      title: "代同步的外部活动",
      start: 1_796_700_000_000,
      end: 1_796_707_200_000,
      place: "4Seas",
      about: "",
      src: { from: "Social Layer", id: "other", group: "4Seas", host: "4Seas" },
      srcHosts: [{ id: "u99", name: "4Seas", image: "", url: "https://app.sola.day/profile/u99", own: true }],
    },
  });
  device.seed(CITY, {
    type: "ev/event",
    key: "sola-linked",
    to: CITY,
    body: {
      title: "绑到我账号的外部活动",
      start: 1_796_800_000_000,
      end: 1_796_807_200_000,
      place: "4Seas",
      about: "",
      src: { from: "Social Layer", id: "linked", group: "4Seas", host: "Ada SL" },
      srcHosts: [{ id: "u1", name: "Ada SL", image: "", url: "https://app.sola.day/profile/u1", own: true }],
    },
  });
  device.seed("did:zu:ada", {
    type: "sola/account",
    key: "u1",
    to: CITY,
    body: { from: "Social Layer", who: "did:zu:ada", on: true },
  });

  const model = await modelOf(device);
  await model.openStudio();
  await settle();
  expect(gardenNow(model).hostedEvents.map((e) => e.title)).toEqual(["绑到我账号的外部活动", "我自己的活动"]);
});

test("the issuer of a reserved visa names its garden's card and imports its website before anyone claims it", async () => {
  const COORD = "did:zu:coord";
  const device = start(garden, { me: COORD, residents: [COORD] });
  const secret = new Uint8Array(32).fill(5);
  device.seed(COORD, {
    type: INVITE_TYPE,
    key: seatInviteKey("alice"),
    to: CITY,
    body: { hash: sha256(secret), seat: seatLock(secret), until: device.ctx.clock.now() + 86_400_000 },
  });
  const model = await modelOf(device);
  const seat = device.records(INVITE_TYPE)[0]?.cid.toString() ?? "";

  await model.seatCard(seat, " Alice ");
  expect(device.records("site/card").map((r) => [r.header.key, r.body])).toEqual([
    [seatKey(seat, "card"), { bio: "", links: [], name: "Alice" }],
  ]);
  await expect(model.seatSite(seat, [{ path: "/about.html", bytes: new Uint8Array([60]), type: "text/html" }])).rejects.toThrow(
    "The top folder needs an index.html file.",
  );
  await model.seatSite(seat, [{ path: "/index.html", bytes: new TextEncoder().encode("<h1>Alice</h1>"), type: "text/html" }]);
  expect(device.records("site/index").map((r) => r.header.key)).toEqual([seatKey(seat, "site")]);
  await settle();
  const view = viewOf(model, seatDid(seat));
  expect(view.card?.body.name).toBe("Alice");
  expect(view.plots.get("")).toBe("static");
  expect((await model.open("alice")).upload).toEqual({
    src: "/.well-known/pol-garden/site/alice/",
    name: "Alice",
    paths: ["/index.html"],
  });

  const byHandleCard = await unwrapOutcome(
    model.commands.setCard.run({
      seat: "@alice",
      name: "Alice Studio",
      bio: "Decentralized designer",
      links: [{ label: "Site", url: "https://alice.example" }],
    }),
  );
  expect(byHandleCard).toEqual({ owner: seatDid(seat), name: "Alice Studio", bio: "Decentralized designer", linksCount: 1 });
  const byHandleImport = await model.commands.import.run({
    format: "static",
    seat: "@alice",
    files: [
      { path: "/index.html", bytes: new TextEncoder().encode("<h1>Alice V2</h1>"), type: "text/html" },
      { path: "/cover.jpg", bytes: Uint8Array.of(255, 216, 255), type: "image/jpeg" },
    ],
  });
  expect(byHandleImport.ok).toBe(true);
  await settle();
  const seatDraft = await unwrapOutcome(model.commands.studioDraft.run({ includeFiles: true, seat: "@alice" }));
  expect(seatDraft.draft.owner).toBe(seatDid(seat));
  expect(seatDraft.draft.rev).toBe(0);
  expect(seatDraft.draft.handle).toBe("alice");
  expect(seatDraft.draft.files.map((f) => f.path)).toEqual(["/index.html", "/cover.jpg"]);
  expect(new TextDecoder().decode(seatDraft.draft.files[0]?.bytes)).toBe("<h1>Alice V2</h1>");
  expect(seatDraft.draft.files[1]?.bytes).toEqual(Uint8Array.of(255, 216, 255));

  const emptySecret = new Uint8Array(32).fill(6);
  device.seed(COORD, {
    type: INVITE_TYPE,
    key: seatInviteKey("empty"),
    to: CITY,
    body: { hash: sha256(emptySecret), seat: seatLock(emptySecret), until: device.ctx.clock.now() + 86_400_000 },
  });
  await settle();
  const emptySeatDraft = await model.commands.studioDraft.run({ includeFiles: true, seat: "@empty" });
  expect(emptySeatDraft.ok).toBe(false);
  if (!emptySeatDraft.ok) {
    expect(emptySeatDraft.error.messageKey).toBe("This reserved visa doesn’t have a published webpage yet.");
  }

  const missingSeatDraft = await model.commands.studioDraft.run({ includeFiles: true, seat: "@nobody" });
  expect(missingSeatDraft.ok).toBe(false);
  if (!missingSeatDraft.ok) {
    expect(missingSeatDraft.error.messageKey).toBe("Reserved visa not found.");
  }

  const expiredSecret = new Uint8Array(32).fill(7);
  device.seed(COORD, {
    type: INVITE_TYPE,
    key: seatInviteKey("expired"),
    to: CITY,
    body: { hash: sha256(expiredSecret), seat: seatLock(expiredSecret), until: device.ctx.clock.now() - 1 },
  });
  await settle();
  const expiredSeatDraft = await model.commands.studioDraft.run({ includeFiles: true, seat: "@expired" });
  expect(expiredSeatDraft.ok).toBe(false);
  if (!expiredSeatDraft.ok) {
    expect(expiredSeatDraft.error.messageKey).toBe("Reserved visa is no longer open.");
  }

  const missingSeat = await model.commands.import.run({
    format: "static",
    seat: "@nobody",
    files: [{ path: "/index.html", bytes: new TextEncoder().encode("<h1>No</h1>"), type: "text/html" }],
  });
  expect(missingSeat.ok).toBe(false);
});

test("a coordinator's garden/revoke removes a guest's card, exhibit, and handle from synced clients", async () => {
  const COORD = "did:zu:coord";
  const GUEST = "did:zu:guest";
  const OTHER = "did:zu:other";
  const device = start(garden, { me: COORD, residents: [COORD, OTHER], roles: ["coordinator"] });
  const t0 = device.ctx.clock.now();
  device.seed(GUEST, { type: "garden/name", key: "lye", to: CITY, at: t0, body: {} });
  device.seed(GUEST, { type: "site/card", key: "card", to: CITY, at: t0, body: { name: "Dr. Kim Lye", bio: "", links: [] } });
  device.seed(GUEST, {
    type: "site/index",
    key: "site",
    to: CITY,
    at: t0,
    body: { kind: "static", files: { "/index.html": { hash: "h1", mime: "text/html", size: 12 } } },
  });

  const model = await modelOf(device);
  expect(gardenNow(model).exhibits.map((e) => e.handle)).toEqual(["lye"]);

  device.seed(OTHER, { type: "garden/revoke", key: GUEST, to: CITY, at: t0 + 10, body: {} });
  await settle();
  expect(gardenNow(model).exhibits.map((e) => e.handle)).toEqual(["lye"]);

  device.seed(COORD, { type: "garden/revoke", key: GUEST, to: CITY, at: t0 + 20, body: { reason: "cleanup" } });
  await settle();
  expect(gardenNow(model).exhibits).toHaveLength(0);
  expect(await model.open("lye")).toEqual({ owner: undefined, site: null });
});

test("two-device replay never resurrects draft-reverted or deleted legacy Studio articles while preserving live articles and their media, and ignores classic garden pages", async () => {
  const AUTHOR = "did:zu:ada";
  const deviceA = start(garden, { me: AUTHOR, residents: [AUTHOR] });
  const modelA = await modelOf(deviceA);
  await named(deviceA, "ada");

  await writeHome(modelA, "经典块级主页。");
  expect(await modelA.publish()).toEqual({ status: "done" });
  const nativePageKeys = deviceA
    .records("site/page")
    .map((r) => r.header.key)
    .sort();
  expect(nativePageKeys.length).toBeGreaterThanOrEqual(2);

  const deviceClassicCheck = start(garden, { me: AUTHOR, residents: [AUTHOR] });
  for (const rec of await deviceA.ctx.store.query({ all: true })) {
    if (rec.body !== undefined) {
      deviceClassicCheck.seed(rec.header.by, {
        type: rec.header.type,
        key: rec.header.key,
        to: rec.header.to ?? CITY,
        at: Number(rec.header.at),
        body: rec.body,
      });
    }
  }
  const classicModel = await modelOf(deviceClassicCheck);
  await classicModel.openStudio();
  await settle();
  expect(classicModel.sources.studio.getSnapshot().articles).toEqual([]);
  deviceClassicCheck.dispose();

  deviceA.tick(10_000);
  const keepImg = await modelA.keepStudioMedia(new Uint8Array([137, 80, 78, 71, 1]), "image/png");
  const draftImg = await modelA.keepStudioMedia(new Uint8Array([137, 80, 78, 71, 2]), "image/png");
  const delImg = await modelA.keepStudioMedia(new Uint8Array([137, 80, 78, 71, 3]), "image/png");

  await modelA.changeStudio((s) => ({
    ...s,
    profile: { ...s.profile, name: "阿达出版站", tagline: "独立随笔" },
    articles: [
      {
        id: "art-keep",
        slug: "still-live",
        date: "2026-12-01",
        title: "Still Live Essay",
        summary: "Remains published",
        html: `<p>Keep body</p><img src="${keepImg.path}">`,
        enabled: true,
      },
      {
        id: "art-draft",
        slug: "reverted-draft",
        date: "2026-12-02",
        title: "Reverted Draft Essay",
        summary: "Turned back into draft",
        html: `<p>Draft body</p><img src="${draftImg.path}">`,
        enabled: true,
      },
      {
        id: "art-del",
        slug: "deleted-essay",
        date: "2026-12-03",
        title: "Deleted Essay",
        summary: "Removed completely",
        html: `<p>Deleted body</p><img src="${delImg.path}">`,
        enabled: true,
      },
    ],
  }));
  expect(await modelA.publishStudioSite()).toEqual({ status: "done" });

  deviceA.tick(10_000);
  await modelA.changeStudio((s) => ({
    ...s,
    articles: s.articles.filter((a) => a.id !== "art-del").map((a) => (a.id === "art-draft" ? { ...a, enabled: false } : a)),
  }));
  expect(await modelA.publishStudioSite()).toEqual({ status: "done" });

  const filesAfterA = Object.keys((deviceA.records("site/index")[0]?.body?.files ?? {}) as Record<string, unknown>).sort();
  expect(filesAfterA).toEqual(["/home.html", "/still-live/index.html", keepImg.path].sort());
  const pageKeysAfterA = deviceA.records("site/page").map((r) => r.header.key);
  expect(pageKeysAfterA).toContain("art-keep");
  expect(pageKeysAfterA).not.toContain("art-draft");
  expect(pageKeysAfterA).not.toContain("art-del");
  for (const nativeKey of nativePageKeys) {
    expect(pageKeysAfterA).toContain(nativeKey);
  }

  for (const queryAll of [false, true]) {
    const deviceB = start(garden, { me: AUTHOR, residents: [AUTHOR] });
    for (const { bytes, type } of deviceA.files.values()) await deviceB.ctx.files.put(bytes, type);
    const replayed = await deviceA.ctx.store.query(queryAll ? { all: true } : {});
    for (const rec of replayed) {
      if (rec.body !== undefined) {
        deviceB.seed(rec.header.by, {
          type: rec.header.type,
          key: rec.header.key,
          to: rec.header.to ?? CITY,
          at: Number(rec.header.at),
          body: rec.body,
        });
      }
    }
    const modelB = await modelOf(deviceB);
    await modelB.openStudio();
    await settle();

    expect(modelB.sources.studio.getSnapshot().articles.map((a) => ({ id: a.id, slug: a.slug, enabled: a.enabled }))).toEqual([
      { id: "art-keep", slug: "still-live", enabled: true },
    ]);

    expect(await modelB.publishStudioSite()).toEqual({ status: "done" });
    const indexB = deviceB.records("site/index")[0]?.body as {
      readonly files: Readonly<Record<string, { readonly hash: string; readonly blob?: unknown }>>;
    };
    expect(Object.keys(indexB.files).sort()).toEqual(["/home.html", "/still-live/index.html", keepImg.path].sort());
    expect(indexB.files[keepImg.path]?.hash).toBe(keepImg.cid);
    expect(indexB.files[keepImg.path]?.blob).toBeDefined();

    const homeRefB = indexB.files["/home.html"];
    const homeBytesB = homeRefB ? deviceB.files.get(homeRefB.hash)?.bytes : undefined;
    const homeHtmlB = new TextDecoder().decode(homeBytesB);
    expect(homeHtmlB).toContain("Still Live Essay");
    expect(homeHtmlB).toContain("./still-live/index.html");
    expect(homeHtmlB).not.toContain("Reverted Draft Essay");
    expect(homeHtmlB).not.toContain("reverted-draft");
    expect(homeHtmlB).not.toContain("Deleted Essay");
    expect(homeHtmlB).not.toContain("deleted-essay");

    const pageKeysB = deviceB.records("site/page").map((r) => r.header.key);
    expect(pageKeysB).toContain("art-keep");
    expect(pageKeysB).not.toContain("art-draft");
    expect(pageKeysB).not.toContain("art-del");
    deviceB.dispose();
  }
  deviceA.dispose();
});
