// What 园地 hands to the view that came with pol (V0.2's editor): the draft
// kept on this device only, what is published read from the records, and
// publishing, which signs the pages, the site's index and the card.

import { reading, readingsAsked, start, type TestDevice } from "@pol/app-kit/testing";
import type { Draft, GardenApi, GardenReader, Published } from "@pol/app-kit/views/garden";
import { expect, test } from "vitest";
import * as garden from "../src/index.ts";
import { NO_NAME } from "../src/site.ts";

const CITY = "did:zu:city";

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const apiOn = async (device: TestDevice): Promise<GardenApi> => {
  const shown = device.shown();
  expect(shown?.view).toBe("garden");
  await settle();
  return shown?.api as GardenApi;
};

/** The draft's home page with its first paragraph set to `text`. */
const writeHome = (api: GardenApi, text: string): void =>
  api.change(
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
    `text:${d0(api)}`,
  );
const d0 = (api: GardenApi): string => api.draft().root;
/** The person takes a name in the city (garden/name): their site is at /@name, and only then can they publish. */
const named = async (device: TestDevice, name = "ada"): Promise<void> => {
  const api = device.shown()?.api as GardenApi | undefined;
  if (!api) throw new Error("园地 showed no view");
  await api.takeName(name);
  await settle();
};
/** The text of the home page's first paragraph. */
const firstText = (api: GardenApi): unknown => api.draft().pages[api.draft().root]?.blocks.find((b) => b.type === "paragraph")?.content;

test("a new site is V0.2's template, kept on this device only, and nothing is signed until the person publishes", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  device.seed("did:zu:ada", { type: "site/card", key: "card", to: CITY, body: { name: "阿达", bio: "种豆子。", links: [] } });
  const api = await apiOn(device);
  const d = api.draft();
  const home = d.pages[d.root];
  // The name as a heading, the bio, "最近在做", and a link to the second page, "关于".
  expect(home?.blocks.map((b) => b.type)).toEqual(["heading", "paragraph", "heading", "paragraph", "pageLink", "paragraph"]);
  expect(home?.blocks[0]?.content).toEqual([{ text: "阿达" }]);
  expect(Object.values(d.pages).map((p) => p.title)).toContain("关于");
  expect(api.publicationReady()).toBe(true);
  expect(api.gardenPub()).toBeNull();
  expect(api.shown()).toEqual({ kind: "", off: false, hidden: null });

  writeHome(api, "第一段。");
  await settle();
  expect(api.draft().rev).toBe(1);
  // Kept with ctx.data, sealed on this device; no record was written.
  expect([...device.kept.keys()].some((k) => k.startsWith("garden/draft"))).toBe(true);
  expect(device.records()).toHaveLength(1);

  // Undo takes the step back; redo puts it again.
  expect(api.undo()).toBe(true);
  expect(firstText(api)).toEqual([{ text: "种豆子。" }]);
  expect(api.redo()).toBe(true);
  expect(firstText(api)).toEqual([{ text: "第一段。" }]);
});

test("the draft comes back from this device when the app opens again", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const api = await apiOn(device);
  writeHome(api, "留在本机。");
  await settle();
  const kept = [...device.kept].find(([k]) => k.startsWith("garden/draft"))?.[1];

  // The app loads again on the same device: what it kept with ctx.data is there.
  garden.apply(device.ctx as never);
  const reopened = await apiOn(device);
  expect(kept).toBeDefined();
  expect(firstText(reopened)).toEqual([{ text: "留在本机。" }]);
});

test("a page is drafted, published, edited and published again, then taken down", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const api = await apiOn(device);
  await named(device);
  writeHome(api, "第一段。");
  expect(api.cardChanged()).toBe(true);

  expect(await api.publish()).toEqual({ status: "done" });
  const pages = device.records("site/page");
  expect(pages).toHaveLength(2);
  const home = pages.find((p) => p.header.key === api.draft().root);
  // Each page keeps the plain fields every reader knows, and V0.2's blocks beside them.
  // The home page has no title of its own: the plain one is the person's name, here their name in the city.
  expect(home?.body).toMatchObject({ title: "ada", home: true, pageTitle: "", order: 0 });
  expect(String(home?.body?.text)).toContain("第一段。");
  expect(Array.isArray(home?.body?.blocks)).toBe(true);
  const [index] = device.records("site/index");
  expect(index?.header).toMatchObject({ by: "did:zu:ada", key: "site", to: CITY });
  expect(index?.body).toMatchObject({ kind: "garden", root: api.draft().root });
  expect(device.records("site/card")[0]?.body).toMatchObject({ name: "ada", bio: "" });

  const pub = api.gardenPub() as Published;
  expect(pub.id).toBe(api.draft().based);
  expect(api.draft().pubRev).toBe(api.draft().rev);
  expect(pub.pages[pub.root]?.blocks.some((b) => b.content?.[0]?.text === "第一段。")).toBe(true);
  expect(api.shown().kind).toBe("garden");
  expect(api.cardChanged()).toBe(false);

  // Edited: the draft is ahead of what is published, until it is published again.
  device.tick(60_000);
  writeHome(api, "改过的一段。");
  expect(api.draft().rev).toBeGreaterThan(api.draft().pubRev ?? 0);
  await api.publish();
  expect(device.records("site/index")).toHaveLength(1);
  expect(api.versions().map((v) => v.off)).toEqual([false, false]);
  expect(String(device.records("site/page").find((p) => p.header.key === api.draft().root)?.body?.text)).toContain("改过的一段。");

  // A page whose link was deleted is no longer part of the site: publishing takes it down.
  api.change((d) => {
    const root = d.pages[d.root];
    if (!root) return d;
    return { ...d, pages: { ...d.pages, [d.root]: { ...root, blocks: root.blocks.filter((b) => b.type !== "pageLink") } } };
  });
  expect(Object.keys(api.draft().pages)).toEqual([api.draft().root]);
  device.tick(60_000);
  await api.publish();
  expect(device.records("site/page").map((p) => p.header.key)).toEqual([api.draft().root]);

  // Taken down: a version that says off; the pages go, the history stays and the person still sees what was shown.
  expect(await api.unpublish()).toBe(true);
  expect(device.records("site/page")).toHaveLength(0);
  expect(device.records("site/index")[0]?.body).toMatchObject({ off: true });
  expect(api.shown()).toMatchObject({ kind: "", off: true });
  expect(api.gardenOf(api.me).site?.off).toBeFalsy();
  expect(api.versions()[0]?.off).toBe(true);

  // Shown again: the last version is signed once more.
  const hidden = api.shown().hidden;
  if (!hidden) throw new Error("no version to show again");
  await api.reshow(hidden.id);
  expect(api.shown().kind).toBe("garden");
  expect(device.records("site/page").map((p) => p.header.key)).toEqual([api.draft().root]);
});

test("a version from the history comes back into the draft, and clearing the draft goes back to what is published", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const api = await apiOn(device);
  await named(device);
  writeHome(api, "第一版。");
  await api.publish();
  const first = api.gardenPub()?.id ?? "";
  device.tick(60_000);
  writeHome(api, "第二版。");
  await api.publish();

  expect(api.useVersion(first)).toBe(true);
  const text = JSON.stringify(api.draft().pages[api.draft().root]);
  expect(text).toContain("第一版。");
  // Taken back into the draft: it is a change, and publishing it would make it the newest.
  expect(api.draft().rev).toBeGreaterThan(api.draft().pubRev ?? 0);

  await api.clearDraft();
  expect(JSON.stringify(api.draft().pages[api.draft().root])).toContain("第二版。");
});

test("the card: the name and the bio, a drawn avatar, signed with the site when they changed", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const api = await apiOn(device);
  await named(device);
  api.setProfile({ name: "阿达", bio: "种豆子。" });
  api.setCard({ avatar: { style: "notionists", seed: "beans1" } });
  expect(api.cardChanged()).toBe(true);
  await api.publish();
  expect(device.records("site/card")[0]?.body).toEqual({
    name: "阿达",
    bio: "种豆子。",
    links: [],
    avatar: { style: "notionists", seed: "beans1" },
  });
  expect(api.gardenOf(api.me).card?.body.name).toBe("阿达");
  expect(api.gardenPub()?.name).toBe("阿达");
  // The same card again is not signed again.
  device.tick(1000);
  await api.publish();
  expect(device.records("site/card")).toHaveLength(1);
});

test("someone who does not live in the city cannot publish, and a site over the quota on the city's host is refused in the person's words", async () => {
  const visitor = start(garden, { me: "did:zu:eve", resident: false });
  const outside = await apiOn(visitor);
  expect(outside.hosted()).toBe(false);
  await expect(outside.publish()).rejects.toThrow("仅本城居民可发布");
  expect(visitor.records()).toHaveLength(0);

  const device = start(garden, { me: "did:zu:ada" });
  const api = await apiOn(device);
  // The city's host counts what the person keeps (ctx.garden); this person's space is full.
  const ctx = device.ctx as unknown as { garden: { mine: () => Promise<unknown> } };
  ctx.garden.mine = async () => ({ did: "did:zu:ada", name: "ada", used: 200_000_000, quota: 200_000_000, resident: true });
  api.load("");
  await settle();
  await expect(api.publish()).rejects.toThrow("空间不足，此服务器为你提供 190 MB");
  expect(device.records("site/page")).toHaveLength(0);
  expect(api.busy()).toBe(false);
});

test("written with no way to the city, the site is published at once and says it waits; once the city has it, it says nothing", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const api = await apiOn(device);
  await named(device);
  device.online(false);
  writeHome(api, "断网时写的。");
  expect(await api.publish()).toEqual({ status: "done" });
  expect(device.records("site/index")[0]?.pending).toBe(true);
  expect(api.gardenPub()?.pending).toBe(true);
  // Written here, so it counts as sent; what waits says so on itself.
  expect(api.sentHere().has(api.gardenPub()?.id ?? "")).toBe(true);

  device.online(true);
  await settle();
  expect(api.gardenPub()?.pending).toBe(false);
});

/** The draft's home page with a picture of this device's (a data: URL) on top. */
const PNG_URL = "data:image/png;base64,iVBORw0KGgo=";
const addPicture = (api: GardenApi): void =>
  api.change((d) => {
    const home = d.pages[d.root];
    if (!home) return d;
    const image = { id: "pic1", type: "image", props: { src: PNG_URL, w: 4, h: 3, caption: "豆田" } };
    return { ...d, pages: { ...d.pages, [d.root]: { ...home, blocks: [image, ...home.blocks] } } };
  });

test("a picture is kept through the file service when the site is published: the version lists it with its blob reference", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const api = await apiOn(device);
  await named(device);
  addPicture(api);
  expect(await api.publish()).toEqual({ status: "done" });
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
  expect(api.draft().pages[api.draft().root]?.blocks[0]?.props).toMatchObject({ media: cid });
  expect(api.gardenPub()?.files[`/media/${cid}`]).toMatchObject({ hash: cid, mime: "image/png" });
  // The editor reads it back from this device.
  expect(api.media(cid as string)).toBe("");
  await settle();
  expect(api.media(cid as string)).toBe(PNG_URL);
  // Published again with nothing changed, the version lists it again with its reference.
  writeHome(api, "又一段。");
  await api.publish();
  const again = device.records("site/index")[0]?.body as { files: Record<string, { blob?: unknown }> };
  expect(again.files[`/media/${cid}`]?.blob).toBeDefined();
});

test("offline, the picture is kept with the site: both wait, and the version says so until the city has them", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const api = await apiOn(device);
  await named(device);
  device.online(false);
  addPicture(api);
  expect(await api.publish()).toEqual({ status: "done" });
  expect([...device.files.values()].map((f) => f.state)).toEqual(["pending"]);
  expect(api.gardenPub()?.pending).toBe(true);
  device.online(true);
  await settle();
  expect([...device.files.values()].map((f) => f.state)).toEqual(["sent"]);
  expect(api.gardenPub()?.pending).toBe(false);
});

test("an avatar picture of the person's own goes with the card, its blob reference with it", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const api = await apiOn(device);
  await named(device);
  const hash = await api.keep(new Uint8Array([9, 9, 9]), "image/webp");
  api.setCard({ avatar: { file: { hash, mime: "image/webp", size: 3 } } });
  await api.publish();
  const card = device.records("site/card")[0]?.body as { avatar: { file: { hash: string; blob: { mime: string } } } };
  expect(card.avatar.file).toMatchObject({ hash, mime: "image/webp", size: 3, blob: { $type: "blob", mime: "image/webp" } });
  await expect(api.keep(new Uint8Array([1]), "application/zip")).rejects.toThrow("may not keep");
});

test("a bookmark's card comes from the city's link service; a picture from a link and an uploaded site are not carried", async () => {
  const link = async () => ({
    url: "https://example.org/a",
    kind: "page",
    title: "Beans",
    desc: "How to grow them",
    site: "Example",
    image: "",
  });
  const device = start(garden, { me: "did:zu:ada", services: { link } });
  const api = await apiOn(device);
  expect(api.canLook()).toBe(true);
  api.change((d) => {
    const home = d.pages[d.root];
    if (!home) return d;
    const mark = { id: "bm1", type: "bookmark", props: { url: "https://example.org/a", title: "" } };
    return { ...d, pages: { ...d.pages, [d.root]: { ...home, blocks: [mark, ...home.blocks] } } };
  });
  await api.fillCard("bm1", "https://example.org/a");
  expect(device.calls).toEqual([{ service: "link", call: "card", input: { url: "https://example.org/a" } }]);
  expect(api.draft().pages[api.draft().root]?.blocks[0]?.props).toMatchObject({
    title: "Beans",
    desc: "How to grow them",
    site: "Example",
  });
  expect(api.looking("bm1")).toBe(false);
  await expect(api.imageFrom("https://example.org/a.png")).rejects.toThrow("pictures are not fetched from links yet");
  await expect(api.uploadSite([{ path: "/index.html", bytes: new Uint8Array([60]), type: "text/html" }])).rejects.toThrow(
    "uploaded sites are not served yet",
  );
  device.serve("link", undefined);
  expect(api.canLook()).toBe(false);
});

test("the reader opens a site by its owner's name, as a visitor's page at /@name draws it", async () => {
  const device = start(garden, { me: "did:zu:ada", residents: ["did:zu:ada"] });
  const api = await apiOn(device);
  const shown = device.allShown().find((x) => x.view === "garden.read");
  const reader = shown?.api as GardenReader;
  expect(await reader.open("ada")).toEqual({ owner: undefined, site: null });
  await named(device);
  api.setProfile({ name: "阿达", bio: "" });
  addPicture(api);
  await api.publish();
  const got = await reader.open("ada");
  expect(got.owner).toBe("did:zu:ada");
  const site = got.site as Published;
  expect(site.name).toBe("阿达");
  expect(Object.values(site.files).map((f) => f.mime)).toEqual(["image/png"]);
});

test("someone's garden is read from what they signed, and a name leads to them", async () => {
  const device = start(garden, { me: "did:zu:ada", residents: ["did:zu:ada", "did:zu:bob"] });
  const api = await apiOn(device);
  await named(device);
  api.setProfile({ name: "阿达", bio: "" });
  await api.publish();

  const bob = start(garden, { me: "did:zu:bob", residents: ["did:zu:ada", "did:zu:bob"] });
  for (const { header, body } of device.records()) {
    bob.seed(header.by, { type: header.type, key: header.key, to: header.to ?? CITY, at: Number(header.at), body: body ?? {} });
  }
  // Someone else's page at the same path is not hers.
  bob.seed("did:zu:mallory", { type: "site/index", key: "site", to: CITY, body: { kind: "garden", root: "x", pages: ["x"], cids: [""] } });
  const reader = await apiOn(bob);
  const ada = reader.gardenOf("did:zu:ada");
  expect(ada.status).toBe("ok");
  expect(ada.site && !ada.site.off && ada.site.name).toBe("阿达");
  expect(ada.plots.get("")).toBe("garden");
  expect(reader.gardenOf("did:zu:mallory").site).toBeNull();
  expect(await reader.resolve("nobody")).toEqual({ kind: "", id: "" });
});

test("a site the city keeps from V0.2 is read from the city's readings of the site's records, and of no other class", async () => {
  // Ada's site as she would sign it.
  const device = start(garden, { me: "did:zu:ada", residents: ["did:zu:ada"] });
  const api = await apiOn(device);
  await named(device);
  api.setProfile({ name: "阿达", bio: "" });
  await api.publish();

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
  const reader = await apiOn(bob);
  const kept = reader.gardenOf(`did:v02:${old}`);
  expect(kept.status).toBe("ok");
  expect(kept.site && !kept.site.off && kept.site.name).toBe("阿达");
  // 园地 asks for the readings of the site's class in one query: no event's, no recording's.
  expect(readingsAsked(bob, CITY)).toEqual(["site/*"]);
});

test("a theme is kept as chosen and cleaned when it is signed: a retired one reads as polis, unreadable text is made readable", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const api = await apiOn(device);
  await named(device);
  api.change((d) => ({ ...d, style: { theme: "neon", colors: { bg: "#000000", ink: "#111111", accent: "not a colour" }, font: "kai" } }));
  // The draft keeps what was chosen; what is signed is cleaned.
  expect(api.draft().style.theme).toBe("neon");
  await api.publish();
  expect(device.records("site/index")[0]?.body?.style).toEqual({ theme: "polis", colors: { bg: "#000000", ink: "#ffffff" }, font: "kai" });
  expect(api.gardenPub()?.style.theme).toBe("polis");
});

test("an imported draft replaces this one, and undo brings this one back; what is not a draft is refused", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const api = await apiOn(device);
  const mine = api.draft();
  const imported: Draft = {
    ...mine,
    root: "home",
    pages: { home: { title: "", blocks: [{ id: "p1", type: "paragraph", content: [{ text: "导入的。" }] }] } },
  };
  api.swapIn(imported);
  expect(firstText(api)).toEqual([{ text: "导入的。" }]);
  expect(api.undo()).toBe(true);
  expect(api.draft().root).toBe(mine.root);
  expect(() => api.swapIn({ v: 9 } as unknown as Draft)).toThrow("无法读取此文件");
});

test("the guided tour is shown once on each device, and again when asked", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const api = await apiOn(device);
  expect(api.guide.get()).toBe("editor upload");
  await api.guide.finish("editor");
  expect(api.guide.get()).toBe("upload");
  api.setPref("folded", ["b1"]);
  garden.apply(device.ctx as never);
  const again = await apiOn(device);
  expect(again.guide.get()).toBe("upload");
  expect(again.pref.folded).toEqual(["b1"]);
  again.guide.start();
  expect(again.guide.get()).toBe("editor upload");
});

test("another device's publish is taken up by a draft that has not changed here", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const api = await apiOn(device);
  await named(device);
  writeHome(api, "这台设备写的。");
  await api.publish();
  const id = api.gardenPub()?.id ?? "";
  // The same person publishes from elsewhere: a newer index, and a page in it.
  device.tick(60_000);
  const root = api.draft().root;
  device.seed("did:zu:ada", {
    type: "site/page",
    key: root,
    to: CITY,
    body: {
      title: "园地",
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
  expect(api.gardenPub()?.id).not.toBe(id);
  expect(firstText(api)).toEqual([{ text: "别处写的。" }]);
  expect(api.draft().based).toBe(api.gardenPub()?.id);
});

test("a person with no name in the city publishes nothing: the site's address is the name, taken first; the card never carries a stand-in", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const api = await apiOn(device);
  writeHome(api, "第一段。");
  // No name: no address, so nothing is signed, and no card with a word in place of a name.
  expect(api.handle()).toBe("");
  expect(api.cardChanged()).toBe(false);
  await expect(api.publish()).rejects.toThrow(NO_NAME);
  expect(device.records()).toHaveLength(0);

  // What is not a name is refused here, before the city's host is asked.
  await expect(api.takeName("Not A Name")).rejects.toThrow();
  expect(device.records()).toHaveLength(0);
  await api.takeName("ada");
  expect(api.handle()).toBe("ada");
  expect(await api.publish()).toEqual({ status: "done" });
  // With no name of their own on the card, the card says the name they took, never 园地.
  expect(device.records("site/card")[0]?.body).toMatchObject({ name: "ada" });
  expect(JSON.stringify(device.records())).not.toContain("园地");
});

test("while the city's host cannot be asked, the person's name is the one this device holds their record of: they still publish", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const api = await apiOn(device);
  await named(device);
  device.online(false);
  const ctx = device.ctx as unknown as { garden: { mine: () => Promise<unknown> } };
  ctx.garden.mine = async () => {
    throw new Error("offline");
  };
  api.load("");
  await settle();
  expect(api.handle()).toBe("ada");
  writeHome(api, "断网时写的。");
  expect(await api.publish()).toEqual({ status: "done" });
  expect(device.records("site/index")[0]?.pending).toBe(true);
});

test("a new site's words come in the person's language once the view gives them; a draft the person changed keeps its own", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  const api = await apiOn(device);
  const titles = (): string[] => Object.values(api.draft().pages).map((p) => p.title);
  expect(titles()).toContain("关于");
  api.templateWords({ doing: "最近在做", about: "關於" });
  expect(titles()).toContain("關於");
  expect(JSON.stringify(api.draft().pages[api.draft().root])).toContain("最近在做");
  writeHome(api, "我的字。");
  api.templateWords({ doing: "Doing", about: "About" });
  expect(titles()).toContain("關於");
  expect(firstText(api)).toEqual([{ text: "我的字。" }]);
});

test("the reader says at once that what is not a name names no one, without asking the city's host", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  await apiOn(device);
  const reader = device.allShown().find((x) => x.view === "garden.read")?.api as GardenReader;
  const ctx = device.ctx as unknown as { garden: { find: (name: string) => Promise<string | undefined> } };
  ctx.garden.find = async () => {
    throw new Error("the host was asked");
  };
  expect(await reader.open("")).toEqual({ owner: undefined, site: null });
  expect(await reader.open("did:zu:ada")).toEqual({ owner: undefined, site: null });
});
