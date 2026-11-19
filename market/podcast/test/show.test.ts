// What 播客 hands to the view that came with pol (V0.2's page for the
// person's own show): read from the records, answered at once, written only
// by a resident, and kept on the device when there is no network.

import { type FakeService, start } from "@pol/app-kit/testing";
import { type EpisodeInput, NO_FEED, NO_FILES, type PodcastApi, type ShowInput } from "@pol/app-kit/views/podcast";
import { expect, test } from "vitest";
import * as podcast from "../src/index.ts";
import { outNow, upcoming } from "../src/show.ts";

const CITY = "did:zu:city";
const NOW = Date.UTC(2026, 10, 18, 12, 0);

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const apiOn = (device: ReturnType<typeof start>): PodcastApi => {
  const shown = device.shown();
  expect(shown?.view).toBe("podcast");
  return shown?.api as PodcastApi;
};

const COVER = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
const AUDIO = new Uint8Array([0x49, 0x44, 0x33, 4, 5, 6, 7]);

/** A cover kept as the page keeps it (flows.js coverFile), as the show's form hands it over. */
async function cover(api: PodcastApi, bytes = COVER): Promise<NonNullable<ShowInput["cover"]>> {
  const entry = await api.keepFile({ hash: "c".repeat(64), mime: "image/jpeg", size: bytes.length, bytes });
  return { path: "/cover.jpg", entry };
}
/** An audio file kept as the page keeps it, with its length in seconds. */
async function audio(api: PodcastApi, guid = "e1", bytes = AUDIO): Promise<NonNullable<EpisodeInput["file"]>> {
  const entry = await api.keepFile({ hash: "a".repeat(64), mime: "audio/mpeg", size: bytes.length, bytes });
  return { path: `/e/${guid}.mp3`, entry, dur: 1800 };
}

const FORM: ShowInput = {
  title: "夜谈",
  about: "睡前聊半小时。",
  author: "主播",
  email: "",
  lang: "zh-CN",
  category: "Society & Culture",
  explicit: false,
};

test("a resident makes a show, adds a scheduled and a past episode, edits and removes one, then takes the show down", async () => {
  const device = start(podcast, { me: "did:zu:ada", now: NOW });
  const api = apiOn(device);
  await settle();
  expect(api.state()).toMatchObject({ body: null, eps: [], hosted: true, city: "本城", sent: false });

  // A show has a cover, as in V0.2.
  await expect(api.saveShow(FORM)).rejects.toThrow("请先选择封面");
  const art = await cover(api);
  await expect(api.saveShow({ ...FORM, cover: art, about: "  " })).rejects.toThrow("请先填写简介");
  await expect(api.saveShow({ ...FORM, cover: art, email: "not-an-email" })).rejects.toThrow("邮箱格式不正确");
  expect(await api.saveShow({ ...FORM, cover: art, email: "host@example.org" })).toBe(true);
  const [show] = device.records("pod/show");
  expect(show?.header).toMatchObject({ by: "did:zu:ada", key: "podcast", to: CITY });
  const { cover: kept, ...details } = (show?.body ?? {}) as { cover: Record<string, unknown> };
  expect(kept).toMatchObject({ path: "/cover.jpg", mime: "image/jpeg", size: COVER.length, cid: art.entry.cid });
  expect(kept.blob).toMatchObject({ $type: "blob", mime: "image/jpeg", size: COVER.length });
  expect(api.state()).toMatchObject({ cover: art.entry.cid, coverType: "image/jpeg" });
  expect(details).toEqual({
    title: "夜谈",
    about: "睡前聊半小时。",
    author: "主播",
    email: "host@example.org",
    lang: "zh-CN",
    category: "Society & Culture",
    explicit: false,
  });

  // An episode has its audio, as in V0.2.
  await expect(api.addEpisode({ title: "第一夜", notes: "", at: NOW })).rejects.toThrow("请先选择音频");
  await expect(api.addEpisode({ title: " ", notes: "", at: NOW, file: await audio(api) })).rejects.toThrow("请先填写标题");
  expect(await api.addEpisode({ title: "第一夜", notes: "开场。", at: NOW - 3_600_000, n: "1", season: "", file: await audio(api) })).toBe(
    true,
  );
  device.tick(1);
  expect(
    await api.addEpisode({ title: "预告", notes: "", at: NOW + 86_400_000, type: "trailer", file: await audio(api, "e2", AUDIO.slice(1)) }),
  ).toBe(true);
  const state = api.state();
  expect(state.body?.show).toMatchObject({ title: "夜谈", author: "主播", email: "host@example.org" });
  // Scheduled first, then those out, newest first; both written by the show's maker for this show.
  expect(state.eps.map((e) => [e.title, e.n, e.type, e.dur, e.file])).toEqual([
    ["预告", undefined, "trailer", 1800, "/e/e2.mp3"],
    ["第一夜", 1, undefined, 1800, "/e/e1.mp3"],
  ]);
  // The enclosure's size is in the record, with the file's CID and blob reference.
  const files = device.records("pod/episode").map((r) => (r.body as { file: { size: number; blob: { size: number } } }).file);
  expect(files.map((f) => [f.size, f.blob.size]).sort()).toEqual([
    [AUDIO.length - 1, AUDIO.length - 1],
    [AUDIO.length, AUDIO.length],
  ]);
  expect(device.records("pod/episode").map((r) => (r.body as { show: string }).show)).toEqual(["did:zu:ada~podcast", "did:zu:ada~podcast"]);

  // Editing keeps the guid (the record's key) and what the form does not touch, such as an older audio address.
  const first = state.eps[1];
  if (!first) throw new Error("the episode is not listed");
  expect(await api.editEpisode(first.guid, { title: "第一夜（修订）", notes: "开场。", at: first.at })).toBe(true);
  expect(api.state().eps.find((e) => e.guid === first.guid)).toMatchObject({ title: "第一夜（修订）" });
  expect(api.state().eps.find((e) => e.guid === first.guid)?.n).toBeUndefined();
  await expect(api.editEpisode("nope", { title: "x", notes: "", at: NOW })).rejects.toThrow("未找到此单集");

  expect(await api.removeEpisode(first.guid)).toBe(true);
  expect(api.state().eps.map((e) => e.title)).toEqual(["预告"]);

  // Saving the details again writes the same show and keeps its key, and its cover.
  expect(await api.saveShow({ ...FORM, title: "夜谈二", email: "" })).toBe(true);
  expect(device.records("pod/show")).toHaveLength(1);
  expect(device.records("pod/show")[0]?.body).not.toHaveProperty("email");
  expect(device.records("pod/show")[0]?.body).toHaveProperty("cover.cid", art.entry.cid);

  expect(await api.unpublishShow()).toBe(true);
  expect(device.records("pod/show")).toHaveLength(0);
  expect(device.records("pod/episode")).toHaveLength(0);
  expect(api.state().body).toBeNull();
});

test("only the person's own show is theirs, with only the episodes they signed for it", async () => {
  const device = start(podcast, { me: "did:zu:bob", now: NOW });
  device.seed("did:zu:ada", { type: "pod/show", key: "podcast", to: CITY, body: { title: "别人的", about: "" } });
  device.seed("did:zu:bob", { type: "pod/show", key: "night-talk", to: CITY, body: { title: "老节目", about: "从前的。" } });
  device.seed("did:zu:mallory", {
    type: "pod/episode",
    key: "x",
    to: CITY,
    body: { show: "did:zu:bob~night-talk", title: "冒名的一集", about: "", at: 1 },
  });
  device.seed("did:zu:bob", {
    type: "pod/episode",
    key: "a",
    to: CITY,
    body: { show: "did:zu:bob~night-talk", title: "旧的一集", about: "", audio: "https://example.org/1.mp3", at: 1 },
  });
  const api = apiOn(device);
  await settle();
  const state = api.state();
  // A show written before V0.2's details reads with their defaults.
  expect(state.body?.show).toMatchObject({ title: "老节目", author: "", category: "Society & Culture", explicit: false });
  expect(state.eps.map((e) => [e.title, e.dur])).toEqual([["旧的一集", 0]]);
  expect(state.sent).toBe(true);
});

test("someone who is not a resident may not publish", async () => {
  const device = start(podcast, { me: "did:zu:eve", resident: false });
  const api = apiOn(device);
  await settle();
  expect(api.state().hosted).toBe(false);
  await expect(api.saveShow(FORM)).rejects.toThrow("仅此服务器所属城的居民可发布节目");
  expect(device.records("pod/show")).toHaveLength(0);
});

test("with no network the show is kept on the device, marked not sent, and goes when the network is back", async () => {
  const device = start(podcast, { me: "did:zu:ada", offline: true });
  const api = apiOn(device);
  await settle();
  // The cover is kept on the device at once; it and the record wait together.
  expect(await api.saveShow({ ...FORM, cover: await cover(api) })).toBe(true);
  expect([...device.files.values()].map((f) => f.state)).toEqual(["pending"]);
  expect(device.records("pod/show")[0]?.pending).toBe(true);
  expect(api.state()).toMatchObject({ sent: false, online: true });
  expect(api.state().cover).not.toBe("");
  expect(api.state().body?.show.title).toBe("夜谈");
  device.online(true);
  await settle();
  expect([...device.files.values()].map((f) => f.state)).toEqual(["sent"]);
  expect(api.state().sent).toBe(true);
});

test("a show keeps only a cover and audio; the feed's address is the feed service's, and an episode's audio is served by the host", async () => {
  const feed: FakeService = async (_call, input) => ({
    path: `/.well-known/pol-feed/${String(input.show)}.xml`,
    url: `https://city.example/.well-known/pol-feed/${String(input.show)}.xml`,
  });
  const device = start(podcast, { me: "did:zu:ada", now: NOW, services: { feed } });
  const api = apiOn(device);
  await settle();
  await expect(api.keepFile({ hash: "0".repeat(64), mime: "video/mp4", size: 1, bytes: new Uint8Array(1) })).rejects.toThrow(NO_FILES);
  expect(() => api.feedUrl()).toThrow(NO_FEED);
  await api.saveShow({ ...FORM, cover: await cover(api) });
  await settle();
  const url = "https://city.example/.well-known/pol-feed/did:zu:ada~podcast.xml";
  expect(device.calls).toEqual([{ service: "feed", call: "url", input: { show: "did:zu:ada~podcast" } }]);
  expect(api.state()).toMatchObject({ feeds: true, feed: url });
  expect(api.feedUrl()).toBe(url);
  const file = await audio(api);
  await api.addEpisode({ title: "第一夜", notes: "", at: NOW, file });
  // The feed reads `audio`: the address the city's host serves the file at.
  expect(device.records("pod/episode")[0]?.body).toHaveProperty("audio", `https://city.example/.well-known/rasl/${file.entry.cid}`);

  // The city stops running its feed service: no address, and the page says so as V0.2 did.
  device.serve("feed", undefined);
  api.retry();
  await settle();
  expect(api.state()).toMatchObject({ feeds: false, feed: "" });
  expect(() => api.feedUrl()).toThrow(NO_FEED);
});

test("without the feed service an episode is written without an address, and the show has no feed", async () => {
  const device = start(podcast, { me: "did:zu:ada", now: NOW });
  const api = apiOn(device);
  await settle();
  await api.saveShow({ ...FORM, cover: await cover(api) });
  await api.addEpisode({ title: "第一夜", notes: "", at: NOW, file: await audio(api) });
  expect(device.records("pod/episode")[0]?.body).not.toHaveProperty("audio");
  expect(api.state()).toMatchObject({ feeds: false, feed: "", page: "" });
});

test("episodes out now come newest first; scheduled ones soonest first", () => {
  const eps = [
    { guid: "a", at: 1 },
    { guid: "b", at: 3 },
    { guid: "c", at: 10 },
    { guid: "d", at: 20 },
  ];
  expect(outNow(eps, 5).map((e) => e.guid)).toEqual(["b", "a"]);
  expect(upcoming(eps, 5).map((e) => e.guid)).toEqual(["c", "d"]);
});
