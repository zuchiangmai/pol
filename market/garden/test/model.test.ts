// 花园's model (src/model.ts, site.ts): the draft kept on this device only,
// what is published read from the records, and publishing, which signs the
// pages, the site's index and the card. The tests drive the model as the
// interface plugin does: they read its sources and call its actions.

import { reading, start, type TestDevice } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import * as garden from "../src/index.ts";
import type { Draft, Garden, GardenModel, Published } from "../src/model.ts";
import { NO_NAME } from "../src/site.ts";

const CITY = "did:zu:city";

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

/** The model 花园 handed the page, once its first reading is done. */
const modelOf = async (device: TestDevice): Promise<GardenModel> => {
  await settle();
  return device.model<GardenModel>("garden");
};
/** What the model says now. */
const draftOf = (model: GardenModel): Draft => model.sources.draft.getSnapshot();
const gardenNow = (model: GardenModel): Garden => model.sources.garden.getSnapshot();

/** The draft's home page with its first paragraph set to `text`. */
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
/** The person takes a name in the city (garden/name): their site is at /@name, and only then can they publish. */
const named = async (device: TestDevice, name = "ada"): Promise<void> => {
  await device.model<GardenModel>("garden").takeName(name);
  await settle();
};
/** The text of the home page's first paragraph. */
/** Someone's garden as the page reads it. */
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
  // The name as a heading, the bio, "最近在做", and a link to the second page, "关于".
  expect(home?.blocks.map((b) => b.type)).toEqual(["heading", "paragraph", "heading", "paragraph", "pageLink", "paragraph"]);
  expect(home?.blocks[0]?.content).toEqual([{ text: "阿达" }]);
  expect(Object.values(d.pages).map((p) => p.title)).toContain("关于");
  expect(gardenNow(model).read).toBe(true);
  expect(gardenNow(model).pub).toBeNull();
  expect(gardenNow(model).shown).toEqual({ kind: "", off: false, hidden: null });

  await writeHome(model, "第一段。");
  await settle();
  expect(draftOf(model).rev).toBe(1);
  // Kept with ctx.data, sealed on this device; no record was written.
  expect([...device.kept.keys()].some((k) => k.startsWith("garden/draft"))).toBe(true);
  expect(device.records()).toHaveLength(1);

  // Undo takes the step back; redo puts it again.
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

  // The app loads again on the same device: what it kept with ctx.data is there.
  garden.apply(device.ctx as never);
  const reopened = await modelOf(device);
  expect(kept).toBeDefined();
  expect(firstText(reopened)).toEqual([{ text: "留在本机。" }]);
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
  // Each page keeps the plain fields every reader knows, and V0.2's blocks beside them.
  // The home page has no title of its own: the plain one is the person's name, here their name in the city.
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

  // Edited: the draft is ahead of what is published, until it is published again.
  device.tick(60_000);
  await writeHome(model, "改过的一段。");
  expect(draftOf(model).rev).toBeGreaterThan(draftOf(model).pubRev ?? 0);
  await model.publish();
  expect(device.records("site/index")).toHaveLength(1);
  expect(gardenNow(model).versions.map((v) => v.off)).toEqual([false, false]);
  expect(String(device.records("site/page").find((p) => p.header.key === draftOf(model).root)?.body?.text)).toContain("改过的一段。");

  // A page whose link was deleted is no longer part of the site: publishing takes it down.
  await model.change((d) => {
    const root = d.pages[d.root];
    if (!root) return d;
    return { ...d, pages: { ...d.pages, [d.root]: { ...root, blocks: root.blocks.filter((b) => b.type !== "pageLink") } } };
  });
  expect(Object.keys(draftOf(model).pages)).toEqual([draftOf(model).root]);
  device.tick(60_000);
  await model.publish();
  expect(device.records("site/page").map((p) => p.header.key)).toEqual([draftOf(model).root]);

  // Taken down: a version that says off; the pages go, the history stays and the person still sees what was shown.
  expect(await model.unpublish()).toBe(true);
  expect(device.records("site/page")).toHaveLength(0);
  expect(device.records("site/index")[0]?.body).toMatchObject({ off: true });
  expect(gardenNow(model).shown).toMatchObject({ kind: "", off: true });
  expect(viewOf(model, gardenNow(model).me).site?.off).toBeFalsy();
  expect(gardenNow(model).versions[0]?.off).toBe(true);

  // Shown again: the last version is signed once more.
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
  // Taken back into the draft: it is a change, and publishing it would make it the newest.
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
  // The same card again is not signed again.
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
  // The city's host counts what the person keeps (ctx.garden), asked as the app opens; this person's space is full.
  const ctx = device.ctx as unknown as { garden: { mine: () => Promise<unknown> } };
  ctx.garden.mine = async () => ({ did: "did:zu:ada", name: "ada", used: 200_000_000, quota: 200_000_000, resident: true });
  const model = await modelOf(device);
  expect(gardenNow(model).handle).toBe("ada");
  expect(gardenNow(model).space).toEqual({ used: 200_000_000, quota: 200_000_000, resident: true });
  await expect(model.publish()).rejects.toThrow("空间不足，此服务器为你提供 190 MB");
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
  // Written here, so it counts as sent; what waits says so on itself.
  expect(gardenNow(model).sent.has(gardenNow(model).pub?.id ?? "")).toBe(true);

  device.online(true);
  await settle();
  expect(gardenNow(model).pub?.pending).toBe(false);
});

/** The draft's home page with a picture of this device's (a data: URL) on top. */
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
  // The page refers to the picture by its CID, and so does the draft from now on.
  const homeRecord = device.records("site/page").find((r) => (r.body as { home?: boolean }).home);
  const home = (homeRecord?.body ?? { blocks: [] }) as { blocks: { props?: object }[] };
  expect(home.blocks[0]?.props).toMatchObject({ media: cid, w: 4, h: 3, caption: "豆田" });
  expect(draftOf(model).pages[draftOf(model).root]?.blocks[0]?.props).toMatchObject({ media: cid });
  expect(gardenNow(model).pub?.files[`/media/${cid}`]).toMatchObject({ hash: cid, mime: "image/png" });
  // The page shows it by its CID (useFile): its type is known.
  expect(gardenNow(model).types.get(cid as string)).toBe("image/png");
  // Published again with nothing changed, the version lists it again with its reference.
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

  // Uploading a static site requires a claimed @name and a root /index.html.
  await expect(model.uploadSite([{ path: "/index.html", bytes: new Uint8Array([60]), type: "text/html" }])).rejects.toThrow(NO_NAME);
  await named(device, "ada");
  await expect(model.uploadSite([{ path: "/about.html", bytes: new Uint8Array([60]), type: "text/html" }])).rejects.toThrow(
    "根目录需要 index.html",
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
  expect(opened.upload).toEqual({ src: "/.well-known/pol-garden/site/ada/", name: "ada" });

  // Unpublish removes the site from the exhibition hall; showForm("static") brings it back.
  await model.unpublish();
  expect(gardenNow(model).exhibits).toHaveLength(0);
  await model.showForm("static");
  expect(gardenNow(model).shown.kind).toBe("static");
  expect(gardenNow(model).exhibits).toHaveLength(1);

  // A city that stops running the link service: the page hears it with the next reading.
  device.serve("link", undefined);
  await model.load();
  expect(gardenNow(model).canLook).toBe(false);
});

test("exhibits only include authors with an active published site, never card-only records", async () => {
  const bob = start(garden, { me: "did:zu:bob", residents: ["did:zu:ada", "did:zu:bob", "did:zu:carl"] });
  // Carl only has a site/card and a name, no published site/index: must NOT appear in exhibits.
  bob.seed("did:zu:carl", { type: "site/card", key: "card", to: CITY, body: { name: "卡尔", bio: "还没发页", links: [] } });
  bob.seed("did:zu:carl", { type: "garden/name", key: "carl", to: CITY, body: {} });
  // Ada has a published garden.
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
  // Someone else's page at the same path is not hers.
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
  // Ada's site as she would sign it.
  const device = start(garden, { me: "did:zu:ada", residents: ["did:zu:ada"] });
  const model = await modelOf(device);
  await named(device);
  await model.change((d) => ({ ...d, profile: { name: "阿达", bio: "" } }));
  await model.publish();

  // The same records as the city keeps them for a V0.2 identity that has not upgraded (kinds/v02.ts): one reading for
  // each, of the record's own type, its v02 naming the author, by the city, to the city.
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
  // 花园's projection unit reads only site/*, garden/*, and v02/link: no event's, no recording's.
  expect(
    bob.queries
      .map((q) => q.type)
      .filter((t): t is string => t !== undefined)
      .sort(),
  ).toEqual(["garden/*", "site/*", "v02/link"]);
});

test("a theme is kept as chosen and cleaned when it is signed: a retired one reads as polis, unreadable text is made readable", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const model = await modelOf(device);
  await named(device);
  await model.change((d) => ({
    ...d,
    style: { theme: "neon", colors: { bg: "#000000", ink: "#111111", accent: "not a colour" }, font: "kai" },
  }));
  // The draft keeps what was chosen; what is signed is cleaned.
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
  await expect(model.swapIn({ v: 9 })).rejects.toThrow("无法读取此文件");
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
  // The same person publishes from elsewhere: a newer index, and a page in it.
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
  // No name: no address, so nothing is signed, and no card with a word in place of a name.
  expect(gardenNow(model).handle).toBe("");
  expect(gardenNow(model).cardChanged).toBe(false);
  await expect(model.publish()).rejects.toThrow(NO_NAME);
  expect(device.records()).toHaveLength(0);

  // What is not a name is refused here, before the city's host is asked.
  await expect(model.takeName("Not A Name")).rejects.toThrow();
  expect(device.records()).toHaveLength(0);
  await model.takeName("ada");
  expect(gardenNow(model).handle).toBe("ada");
  expect(await model.publish()).toEqual({ status: "done" });
  // With no name of their own on the card, the card says the name they took, never 花园.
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
  // The app opens again with no way to the city: the name is the one this device holds the record of.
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
  expect(await model.open("")).toEqual({ owner: undefined, site: null });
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

  // Reopen on the same dead-host device: stored draft is recovered locally without awaiting host services.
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
  // Someone else's card arrives: read again, from this device.
  device.seed("did:zu:bob", { type: "site/card", key: "card", to: CITY, body: { name: "鲍勃", bio: "", links: [] } });
  device.online(true);
  await settle();
  expect(viewOf(model, "did:zu:bob").card?.body.name).toBe("鲍勃");
  expect(refresh).not.toHaveBeenCalled();
  expect(mine).not.toHaveBeenCalled();
  // What the person's own part says did not change: the same objects.
  expect(gardenNow(model).versions).toBe(before.versions);
  expect(gardenNow(model).shown).toEqual(before.shown);
  const now = gardenNow(model);
  await model.load();
  expect(gardenNow(model)).toBe(now);
});
