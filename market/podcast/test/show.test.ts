// What 播客 hands to the view that came with pol (V0.2's page for the
// person's own show): read from the records, answered at once, written only
// by a resident, and kept on the device when there is no network.

import { start } from "@pol/app-kit/testing";
import { NO_FEED, NO_FILES, type PodcastApi, type ShowInput } from "@pol/app-kit/views/podcast";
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

  await expect(api.saveShow({ ...FORM, about: "  " })).rejects.toThrow("请先填写简介");
  await expect(api.saveShow({ ...FORM, email: "not-an-email" })).rejects.toThrow("邮箱格式不正确");
  expect(await api.saveShow({ ...FORM, email: "host@example.org" })).toBe(true);
  const [show] = device.records("pod/show");
  expect(show?.header).toMatchObject({ by: "did:zu:ada", key: "podcast", to: CITY });
  expect(show?.body).toEqual({
    title: "夜谈",
    about: "睡前聊半小时。",
    author: "主播",
    email: "host@example.org",
    lang: "zh-CN",
    category: "Society & Culture",
    explicit: false,
  });

  await expect(api.addEpisode({ title: " ", notes: "", at: NOW })).rejects.toThrow("请先填写标题");
  expect(await api.addEpisode({ title: "第一夜", notes: "开场。", at: NOW - 3_600_000, n: "1", season: "" })).toBe(true);
  device.tick(1);
  expect(await api.addEpisode({ title: "预告", notes: "", at: NOW + 86_400_000, type: "trailer" })).toBe(true);
  const state = api.state();
  expect(state.body?.show).toMatchObject({ title: "夜谈", author: "主播", email: "host@example.org" });
  // Scheduled first, then those out, newest first; both written by the show's maker for this show.
  expect(state.eps.map((e) => [e.title, e.n, e.type])).toEqual([
    ["预告", undefined, "trailer"],
    ["第一夜", 1, undefined],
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

  // Saving the details again writes the same show and keeps its key.
  expect(await api.saveShow({ ...FORM, title: "夜谈二", email: "" })).toBe(true);
  expect(device.records("pod/show")).toHaveLength(1);
  expect(device.records("pod/show")[0]?.body).not.toHaveProperty("email");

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
  expect(await api.saveShow(FORM)).toBe(true);
  expect(api.state()).toMatchObject({ sent: false, online: true });
  expect(api.state().body?.show.title).toBe("夜谈");
  device.online(true);
  await settle();
  expect(api.state().sent).toBe(true);
});

test("files and the feed wait for the city's host, and say so", async () => {
  const device = start(podcast, { me: "did:zu:ada" });
  const api = apiOn(device);
  await expect(api.keepFile({ hash: "0".repeat(64), mime: "audio/mpeg", size: 1, bytes: new Uint8Array(1) })).rejects.toThrow(NO_FILES);
  expect(() => api.feedUrl()).toThrow(NO_FEED);
  await settle();
  expect(api.state()).toMatchObject({ feed: "", page: "", cover: "" });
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
