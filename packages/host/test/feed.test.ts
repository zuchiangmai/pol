// feed: a show's RSS feed from the records the podcast app writes, kept by
// the host's own storage: what counts (the maker's episodes with audio whose
// time has come, the current version of each), who is served (a resident's
// show), and the answer's headers.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bodyCid, type Cid, randomSecretKey, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { afterEach, beforeEach, expect, test } from "vitest";
import { deliver, Storage, staticKeys } from "../src/index.ts";
import { answerFeed, Config, type FeedOptions, feedPath, feedProvider, podcastGuid } from "../src/plugins/feed.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ANA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BEN = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const signer = secretKeySigner(randomSecretKey());
const keys = staticKeys({ [ANA]: [signer.pub], [BEN]: [signer.pub] });
const NOW = Date.UTC(2026, 10, 19, 10, 0, 0);

const config = (over: Partial<Config> = {}): Config => {
  const read = Config["~standard"].validate(over);
  if ("issues" in read && read.issues) throw new Error(String(read.issues[0]?.message));
  return (read as { value: Config }).value;
};

let dir: string;
let storage: Storage;
let opts: FeedOptions;
let t = NOW - 100_000;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-feed-"));
  storage = new Storage(dir);
  opts = { config: config(), storage, city: CITY, resident: (did) => did === ANA, now: () => NOW };
});

afterEach(() => {
  storage.close();
  rmSync(dir, { recursive: true, force: true });
});

async function put(by: string, type: string, key: string, body: ValueMap | null, prev: Cid[] = []): Promise<Cid> {
  const header = await signRecord({ by, to: CITY, type, key, at: t++, prev, body: body ? bodyCid(body) : null }, signer);
  const blocks = body ? { [bodyCid(body).toString()]: body } : {};
  const stat = await deliver({ storage, keys }, { recs: [header], blocks });
  expect(stat[recordCid(header).toString()]).toBe("ok");
  return recordCid(header);
}

const SHOW = `${ANA}~talks`;
const get = (path: string, init: RequestInit = {}) =>
  answerFeed(new Request(`https://city.example${path}`, init), path.slice("/.well-known/pol-feed/".length), opts);

test("the feed of a resident's show: their episodes with audio, newest first, the current version of each", async () => {
  await put(ANA, "pod/show", "talks", { title: "Talks & <more>", about: "Weekly." });
  const first = await put(ANA, "pod/episode", "e1", {
    show: SHOW,
    title: "One",
    about: "",
    audio: "https://cdn.example/1.mp3",
    at: NOW - 5000,
  });
  // Edited, and now with what 播客 records of the kept file: the feed says its size and type.
  await put(
    ANA,
    "pod/episode",
    "e1",
    {
      show: SHOW,
      title: "One, edited",
      about: "",
      audio: "https://cdn.example/1.mp3",
      at: NOW - 5000,
      file: { path: "one.ogg", size: 1234567, mime: "audio/ogg" },
    },
    [first],
  );
  await put(ANA, "pod/episode", "e2", { show: SHOW, title: "Two", about: "Notes", audio: "https://cdn.example/2.m4a", at: NOW - 1000 });
  await put(ANA, "pod/episode", "e3", { show: SHOW, title: "No audio", about: "", at: NOW - 900 });
  await put(ANA, "pod/episode", "e4", { show: SHOW, title: "Later", about: "", audio: "https://cdn.example/4.mp3", at: NOW + 60_000 });
  await put(ANA, "pod/episode", "e5", {
    show: `${ANA}~other`,
    title: "Other show",
    about: "",
    audio: "https://cdn.example/5.mp3",
    at: NOW,
  });
  await put(BEN, "pod/episode", "e6", { show: SHOW, title: "Not the maker", about: "", audio: "https://cdn.example/6.mp3", at: NOW });

  const res = get(feedPath(SHOW));
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("application/rss+xml; charset=utf-8");
  expect(res.headers.get("access-control-allow-origin")).toBe("*");
  const xml = await res.text();
  expect(xml).toContain("<title>Talks &amp; &lt;more&gt;</title>");
  expect(xml).toContain(`<atom:link href="https://city.example${feedPath(SHOW)}" rel="self" type="application/rss+xml"/>`);
  expect(xml).toContain(`<podcast:guid>${podcastGuid(`https://city.example${feedPath(SHOW)}`)}</podcast:guid>`);
  const titles = [...xml.matchAll(/<item>\n<title>([^<]*)<\/title>/g)].map((m) => m[1]);
  expect(titles).toEqual(["Two", "One, edited"]);
  expect(xml).toContain('<enclosure url="https://cdn.example/2.m4a" length="0" type="audio/mp4"/>');
  expect(xml).toContain('<enclosure url="https://cdn.example/1.mp3" length="1234567" type="audio/ogg"/>');
  expect(xml).toContain(`<pubDate>${new Date(NOW - 1000).toUTCString()}</pubDate>`);

  const etag = res.headers.get("etag") as string;
  expect(get(feedPath(SHOW), { headers: { "if-none-match": etag } }).status).toBe(304);
  const head = get(feedPath(SHOW), { method: "HEAD" });
  expect([head.status, await head.text()]).toEqual([200, ""]);
});

test("no feed for someone who is not a resident, a removed show, or a path that is not a show", async () => {
  await put(BEN, "pod/show", "talks", { title: "Ben's", about: "" });
  expect(get(feedPath(`${BEN}~talks`)).status).toBe(404);
  const show = await put(ANA, "pod/show", "talks", { title: "Ana's", about: "" });
  expect(get(feedPath(SHOW)).status).toBe(200);
  await put(ANA, "pod/show", "talks", null, [show]);
  expect(get(feedPath(SHOW)).status).toBe(404);
  expect(get("/.well-known/pol-feed/nothing.xml").status).toBe(404);
  expect(get(`/.well-known/pol-feed/${SHOW}`).status).toBe(404);
});

test("feed/url says where a show's feed is", async () => {
  expect(await feedProvider(config({ origin: "https://city.example/" })).call("url", { show: SHOW }, { to: CITY })).toEqual({
    path: feedPath(SHOW),
    url: `https://city.example${feedPath(SHOW)}`,
  });
  expect(await feedProvider(config()).call("url", { show: SHOW }, { to: CITY })).toEqual({ path: feedPath(SHOW), url: feedPath(SHOW) });
  await expect(feedProvider(config()).call("url", { show: "x" }, { to: CITY })).rejects.toMatchObject({ word: "bad" });
});
