import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryQuota, Running, type Who } from "@pol/svc-kit";
import { Cid, RAW, toHex } from "@pol/zu";
import { afterEach, expect, test } from "vitest";
import {
  type AdapterEnv,
  bskyAdapter,
  descriptions,
  farcasterAdapter,
  fbAdapter,
  fileAccountCreds,
  fileQueueStore,
  fileSocialMedia,
  insAdapter,
  MAX_SOCIAL_VIDEO_BYTES,
  PendingAuthTable,
  serveSocialMedia,
  socialPlatformProvider,
  startSocialScheduler,
  threadsAdapter,
  xAdapter,
} from "../src/social.ts";
import { dayMeter } from "./meter.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-social-video-"));
  dirs.push(dir);
  return dir;
}

const CITY = "did:zu:city";
const ADA = "did:zu:ada";

function mp4Sample(size = 64, brand = "isom"): Uint8Array {
  const bytes = new Uint8Array(Math.max(16, size));
  bytes[3] = 0x10;
  bytes[4] = 0x66;
  bytes[5] = 0x74;
  bytes[6] = 0x79;
  bytes[7] = 0x70;
  bytes[8] = brand.charCodeAt(0);
  bytes[9] = brand.charCodeAt(1);
  bytes[10] = brand.charCodeAt(2);
  bytes[11] = brand.charCodeAt(3);
  for (let i = 16; i < bytes.byteLength; i++) bytes[i] = i & 0xff;
  return bytes;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("fileSocialMedia stages MP4 and MOV videos up to 50 MB and rejects WebM, corrupt headers, or >50 MB blobs", () => {
  const root = makeRoot();
  const store = fileSocialMedia(root, CITY);

  const mp4 = mp4Sample(128, "mp42");
  const mov = mp4Sample(128, "qt  ");
  const mp4Cid = store.put(mp4, "video/mp4");
  const movCid = store.put(mov, "video/quicktime");
  expect(store.read(mp4Cid)).toEqual(mp4);
  expect(store.read(movCid)).toEqual(mov);
  expect(MAX_SOCIAL_VIDEO_BYTES).toBe(50 * 1024 * 1024);

  const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
  expect(() => store.put(webm, "video/webm")).toThrow(/MP4|MOV|valid/i);
  expect(() => store.put(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), "video/mp4")).toThrow();

  const huge = new Uint8Array(MAX_SOCIAL_VIDEO_BYTES + 1);
  huge.set(mp4Sample(16), 0);
  expect(() => store.put(huge, "video/mp4")).toThrow(/50 MB/);
});

test("serveSocialMedia serves staged MP4/MOV with Content-Type, Accept-Ranges, HEAD, and 206 byte ranges", async () => {
  const root = makeRoot();
  const store = fileSocialMedia(root, CITY);
  const mp4 = mp4Sample(40, "mp42");
  const cid = store.put(mp4, "video/mp4");

  const headRes = serveSocialMedia(
    new Request(`https://polis.exe.xyz/.well-known/pol-social/media/${cid}.mp4`, { method: "HEAD" }),
    `${cid}.mp4`,
    (id) => store.read(id),
  );
  expect(headRes.status).toBe(200);
  expect(headRes.headers.get("content-type")).toBe("video/mp4");
  expect(headRes.headers.get("content-length")).toBe("40");
  expect(headRes.headers.get("accept-ranges")).toBe("bytes");

  const rangeRes = serveSocialMedia(
    new Request(`https://polis.exe.xyz/.well-known/pol-social/media/${cid}.mp4`, {
      method: "GET",
      headers: { range: "bytes=4-11" },
    }),
    `${cid}.mp4`,
    (id) => store.read(id),
  );
  expect(rangeRes.status).toBe(206);
  expect(rangeRes.headers.get("content-range")).toBe("bytes 4-11/40");
  expect(rangeRes.headers.get("content-length")).toBe("8");
  expect(new Uint8Array(await rangeRes.arrayBuffer())).toEqual(mp4.subarray(4, 12));
});

test("X chunked video upload, Instagram Reels container publish, Facebook Page video upload, scheduler dispatch, and Bsky/FC refusal", async () => {
  const root = makeRoot();
  let clock = 1_764_100_000_000;
  const media = fileSocialMedia(root, CITY);
  const creds = fileAccountCreds(root, CITY);
  const queue = fileQueueStore(root, CITY);

  const bigClip = mp4Sample(4 * 1024 * 1024 + 512, "mp42");
  const xInitBodies: Record<string, unknown>[] = [];
  let xAppendChunks = 0;
  let xFinalizeCount = 0;
  let xStatusChecks = 0;
  const igContainerParams: URLSearchParams[] = [];
  let fbVideoUploads = 0;
  let fbVideoDesc = "";

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url === "https://api.x.com/2/media/upload/initialize") {
      xInitBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return jsonResponse({ data: { id: "x-vid-99" } });
    }
    if (url === "https://api.x.com/2/media/upload/x-vid-99/append") {
      xAppendChunks += 1;
      return jsonResponse({ data: { expires_after_secs: 3600 } });
    }
    if (url === "https://api.x.com/2/media/upload/x-vid-99/finalize") {
      xFinalizeCount += 1;
      return jsonResponse({ data: { id: "x-vid-99", processing_info: { state: "pending" } } });
    }
    if (url.startsWith("https://api.x.com/2/media/upload?command=STATUS")) {
      xStatusChecks += 1;
      return jsonResponse({
        data: { id: "x-vid-99", processing_info: { state: xStatusChecks >= 2 ? "succeeded" : "in_progress" } },
      });
    }
    if (url === "https://api.x.com/2/tweets") {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { media?: { media_ids?: string[] } };
      expect(payload.media?.media_ids).toEqual(["x-vid-99"]);
      return jsonResponse({ data: { id: "tw-vid-1" } });
    }
    if (url === "https://graph.instagram.com/v21.0/ig-1/media") {
      igContainerParams.push(new URLSearchParams(String(init?.body ?? "")));
      return jsonResponse({ id: "ig-reel-cont-1" });
    }
    if (url.startsWith("https://graph.instagram.com/v21.0/ig-reel-cont-1")) {
      return jsonResponse({ status_code: "FINISHED" });
    }
    if (url === "https://graph.instagram.com/v21.0/ig-1/media_publish") {
      return jsonResponse({ id: "ig-reel-pub-1" });
    }
    if (url.startsWith("https://graph.instagram.com/v21.0/ig-reel-pub-1")) {
      return jsonResponse({ permalink: "https://www.instagram.com/reel/REEL123/" });
    }
    if (url === "https://graph.facebook.com/v21.0/page-1/videos") {
      fbVideoUploads += 1;
      const form = init?.body as FormData;
      fbVideoDesc = String(form.get("description") ?? "");
      return jsonResponse({ id: "fb-vid-1" });
    }
    if (url.startsWith("https://graph.facebook.com/v21.0/fb-vid-1")) {
      return jsonResponse({ permalink_url: "/zuchiangmai/videos/fb-vid-1/" });
    }
    return jsonResponse({}, 404);
  };

  const env: AdapterEnv = {
    fetcher: fakeFetch,
    timeoutMs: 5_000,
    publicOrigin: "https://polis.exe.xyz",
    readBlob: (cid) => media.read(cid),
    pending: new PendingAuthTable(() => clock),
    now: () => clock,
    pollDelayMs: 0,
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };

  const adapters = {
    bsky: bskyAdapter(env),
    farcaster: farcasterAdapter(env),
    x: xAdapter(env),
    ins: insAdapter(env),
    fb: fbAdapter(env),
    threads: threadsAdapter(env),
  };

  creds.write("x", ADA, {
    token: "x-tok",
    account: { id: "u-x", handle: "ada_x", name: "Ada X" },
    at: clock,
    broken: false,
  });
  creds.write("ins", ADA, {
    token: "ig-tok",
    account: { id: "ig-1", handle: "ada_ig", name: "Ada IG" },
    at: clock,
    broken: false,
  });
  creds.write("fb", ADA, {
    token: "fb-page-tok",
    account: { id: "page-1", handle: "zuchiangmai", name: "Zuzalu Chiangmai" },
    at: clock,
    broken: false,
  });
  creds.write("bsky", ADA, {
    token: "bsky-jwt",
    pds: "https://bsky.social",
    account: { id: "did:plc:ada", handle: "ada.bsky.social", name: "Ada" },
    at: clock,
    broken: false,
  });
  creds.write("farcaster", ADA, {
    token: "fc-signer",
    fid: "42",
    secret: "neynar-k",
    account: { id: "42", handle: "ada", name: "Ada" },
    at: clock,
    broken: false,
  });

  const makeProv = (platform: keyof typeof adapters) =>
    socialPlatformProvider({
      city: CITY,
      description: descriptions[platform],
      adapter: adapters[platform],
      creds,
      queue,
      media,
      meter: dayMeter(
        memoryQuota(() => clock),
        20,
        200,
      ),
      running: new Running(4),
      now: () => clock,
      is: (asker, who: Who) => asker === ADA && who === "resident",
      who: "resident",
    });

  const xProv = makeProv("x");
  const insProv = makeProv("ins");
  const fbProv = makeProv("fb");
  const bskyProv = makeProv("bsky");
  const fcProv = makeProv("farcaster");

  const splitAt = 4 * 1024 * 1024;
  const part0 = await xProv.call(
    "upload",
    {
      bytes: bigClip.subarray(0, splitAt),
      mime: "video/mp4",
      uploadId: "up-vid-1",
      offset: 0,
      total: bigClip.byteLength,
      done: false,
    },
    { asker: ADA, to: CITY },
  );
  expect(part0.cid).toBe("");
  const uploaded = await xProv.call(
    "upload",
    {
      bytes: bigClip.subarray(splitAt),
      mime: "video/mp4",
      uploadId: "up-vid-1",
      offset: splitAt,
      total: bigClip.byteLength,
      done: true,
    },
    { asker: ADA, to: CITY },
  );
  const vidCid = String(uploaded.cid);

  const xRes = await xProv.call(
    "publish",
    { posts: [{ text: "Opening night clip", media: [{ cid: vidCid, mime: "video/mp4" }] }] },
    { asker: ADA, to: CITY },
  );
  expect(xInitBodies[0]).toMatchObject({
    total_bytes: bigClip.byteLength,
    media_type: "video/mp4",
    media_category: "tweet_video",
  });
  expect(xAppendChunks).toBe(2);
  expect(xFinalizeCount).toBe(1);
  expect(xStatusChecks).toBe(2);
  expect(xRes.items).toEqual([{ id: "tw-vid-1", url: "https://x.com/ada_x/status/tw-vid-1" }]);

  await expect(
    xProv.call(
      "publish",
      {
        posts: [
          {
            text: "Mixed invalid",
            media: [
              { cid: vidCid, mime: "video/mp4" },
              { cid: vidCid, mime: "image/jpeg" },
            ],
          },
        ],
      },
      { asker: ADA, to: CITY },
    ),
  ).rejects.toMatchObject({ word: "bad" });

  const insRes = await insProv.call(
    "publish",
    {
      caption: "Chiang Mai Reel #Zuzalu",
      posts: [{ text: "Chiang Mai Reel", media: [{ cid: vidCid, mime: "video/mp4" }] }],
    },
    { asker: ADA, to: CITY },
  );
  expect(igContainerParams[0]?.get("media_type")).toBe("REELS");
  expect(igContainerParams[0]?.get("video_url")).toBe(`https://polis.exe.xyz/.well-known/pol-social/media/${vidCid}.mp4`);
  expect(igContainerParams[0]?.get("caption")).toBe("Chiang Mai Reel #Zuzalu");
  expect(insRes.items).toEqual([{ id: "ig-reel-pub-1", url: "https://www.instagram.com/reel/REEL123/" }]);

  await fbProv.call(
    "schedule",
    {
      id: "sched-fb-vid",
      runAt: clock + 60_000,
      posts: [{ text: "Scheduled Page video", media: [{ cid: vidCid, mime: "video/mp4" }] }],
    },
    { asker: ADA, to: CITY },
  );
  clock += 61_000;
  const meters = {
    bsky: dayMeter(
      memoryQuota(() => clock),
      20,
      200,
    ),
    farcaster: dayMeter(
      memoryQuota(() => clock),
      20,
      200,
    ),
    x: dayMeter(
      memoryQuota(() => clock),
      20,
      200,
    ),
    ins: dayMeter(
      memoryQuota(() => clock),
      20,
      200,
    ),
    fb: dayMeter(
      memoryQuota(() => clock),
      20,
      200,
    ),
    threads: dayMeter(
      memoryQuota(() => clock),
      20,
      200,
    ),
  };
  const scheduler = startSocialScheduler({
    city: CITY,
    queue,
    creds,
    media,
    adapters,
    meters,
    tickMs: 60_000,
    now: () => clock,
  });
  await scheduler.soon();
  scheduler.stop();

  expect(fbVideoUploads).toBe(1);
  expect(fbVideoDesc).toBe("Scheduled Page video");
  const fbJobs = queue.list("fb", ADA);
  expect(fbJobs[0]).toMatchObject({
    id: "sched-fb-vid",
    status: "sent",
    url: "https://www.facebook.com/zuchiangmai/videos/fb-vid-1/",
  });

  await expect(
    bskyProv.call("publish", { posts: [{ text: "No video", media: [{ cid: vidCid, mime: "video/mp4" }] }] }, { asker: ADA, to: CITY }),
  ).rejects.toMatchObject({ word: "refused" });
  await expect(
    fcProv.call("publish", { posts: [{ text: "No video", media: [{ cid: vidCid, mime: "video/mp4" }] }] }, { asker: ADA, to: CITY }),
  ).rejects.toMatchObject({ word: "refused" });
});

test("upload stages an existing host raw blob by CID with zero byte payload, enforces magic header and size limits, and answers not-found when absent", async () => {
  const root = makeRoot();
  const clock = Date.UTC(2026, 10, 26, 12, 0, 0);
  const media = fileSocialMedia(root, CITY, () => clock);
  const creds = fileAccountCreds(root, CITY);
  const queue = fileQueueStore(root, CITY);
  const env: AdapterEnv = {
    fetcher: async () => jsonResponse({}, 404),
    timeoutMs: 5_000,
    publicOrigin: "https://polis.exe.xyz",
    readBlob: (cid) => media.read(cid),
    pending: new PendingAuthTable(() => clock),
    now: () => clock,
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };
  const xProv = socialPlatformProvider({
    city: CITY,
    description: descriptions.x,
    adapter: xAdapter(env),
    creds,
    queue,
    media,
    meter: dayMeter(
      memoryQuota(() => clock),
      20,
      200,
    ),
    running: new Running(4),
    now: () => clock,
    is: (asker, who: Who) => asker === ADA && who === "resident",
    who: "resident",
  });

  const clip = mp4Sample(4_096);
  const clipCid = Cid.of(RAW, clip);
  await expect(xProv.call("upload", { cid: clipCid.toString(), mime: "video/mp4" }, { asker: ADA, to: CITY })).rejects.toMatchObject({
    word: "not-found",
  });

  const writeHostBlob = (payload: Uint8Array): { cid: Cid; path: string } => {
    const cid = Cid.of(RAW, payload);
    const bucket = join(root, "blobs", toHex(cid.digest.subarray(0, 1)));
    mkdirSync(bucket, { recursive: true });
    const path = join(bucket, cid.toString());
    writeFileSync(path, payload);
    chmodSync(path, 0o444);
    return { cid, path };
  };

  const storedClip = writeHostBlob(clip);
  const stagedRes = await xProv.call("upload", { cid: storedClip.cid.toString(), mime: "video/mp4" }, { asker: ADA, to: CITY });
  expect(stagedRes).toEqual({ cid: storedClip.cid.toString() });

  rmSync(storedClip.path, { force: true });
  expect(media.read(storedClip.cid.toString())).toEqual(clip);

  const notAnImage = writeHostBlob(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]));
  await expect(xProv.call("upload", { cid: notAnImage.cid.toString(), mime: "image/png" }, { asker: ADA, to: CITY })).rejects.toMatchObject(
    { word: "bad" },
  );

  const overImage = new Uint8Array(5 * 1024 * 1024 + 32);
  overImage.set([0xff, 0xd8, 0xff, 0xe0], 0);
  const storedOverImage = writeHostBlob(overImage);
  await expect(
    xProv.call("upload", { cid: storedOverImage.cid.toString(), mime: "image/jpeg" }, { asker: ADA, to: CITY }),
  ).rejects.toMatchObject({ word: "big" });
});
