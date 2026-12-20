import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SOCIAL_ENTITY_TYPE } from "@pol/contract/svc/social";
import { Storage } from "@pol/host";
import { cityKeys, type SvcFailure, type Who } from "@pol/svc-kit";
import {
  bodyCid,
  type CityState,
  createGenesis,
  encode,
  publicKeyOf,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  rotationKey,
  secretKeySigner,
  signRecord,
  toMultikey,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { accountPostsJustOne, twitterTweetToCandidate } from "../src/adapters-cn.ts";
import {
  Config,
  type EchoAdapterEnv,
  echoProvider,
  extractXArticleAndText,
  fetchAccountPosts,
  fetchFxTwitterTweet,
  fileEchoStateStore,
  inspectExternalUrl,
  isBareXArticleOrShortlink,
  searchChannel,
} from "../src/index.ts";
import type { HostCitiesFace, HostEchoSnapshotPayload } from "../src/ledger.ts";

const ARTICLE_TWEET_ID = "2129092390556447064";
const ARTICLE_ID = "2129086945536204800";
const ARTICLE_TITLE = "Pain, Posture & the Nervous System";
const ARTICLE_PREVIEW = "Chronic pain rarely originates where it hurts; postural tone reflects nervous system safety.";
const BARE_TCO = "https://t.co/h0aFsrIPwF";
const BARE_ARTICLE_URL = `https://x.com/i/article/${ARTICLE_ID}`;

function validConfig(over: Record<string, unknown> = {}): Config {
  const res = Config["~standard"].validate(over) as { value?: Config; issues?: { message: string }[] };
  if (res.issues) throw new Error(res.issues[0]?.message);
  return res.value as Config;
}

describe("X Article and note_tweet inline extraction", () => {
  test("isBareXArticleOrShortlink and extractXArticleAndText handle bare t.co and x.com/i/article tokens", () => {
    expect(isBareXArticleOrShortlink(undefined)).toBe(true);
    expect(isBareXArticleOrShortlink("   ")).toBe(true);
    expect(isBareXArticleOrShortlink(BARE_TCO)).toBe(true);
    expect(isBareXArticleOrShortlink(BARE_ARTICLE_URL)).toBe(true);
    expect(isBareXArticleOrShortlink(`http://t.co/abc123 https://www.twitter.com/i/article/${ARTICLE_ID}`)).toBe(true);
    expect(isBareXArticleOrShortlink(`New essay out today ${BARE_TCO}`)).toBe(false);
    expect(isBareXArticleOrShortlink(`https://x.com/4seasDeSoc/status/${ARTICLE_TWEET_ID}`)).toBe(false);

    const withIntro = extractXArticleAndText({
      text: `Field notes from Chiang Mai ${BARE_TCO}`,
      article: { title: ARTICLE_TITLE, preview_text: ARTICLE_PREVIEW },
    });
    expect(withIntro).toEqual({
      title: ARTICLE_TITLE,
      text: "Field notes from Chiang Mai",
    });

    const titleOnly = extractXArticleAndText({
      text: BARE_TCO,
      article: { title: ARTICLE_TITLE },
    });
    expect(titleOnly).toEqual({ title: ARTICLE_TITLE });
  });

  test("fetchFxTwitterTweet validates returned tweet id against requested id", async () => {
    const mismatch = await fetchFxTwitterTweet(
      ARTICLE_TWEET_ID,
      "4seasDeSoc",
      (async () =>
        Response.json({
          code: 200,
          tweet: { id: "999999", text: "Wrong tweet" },
        })) as typeof fetch,
      1000,
    );
    expect(mismatch).toBeUndefined();
  });

  test("extracts flat fxtwitter article fields, likes, and created_timestamp in twitterTweetToCandidate", () => {
    const createdSec = 1_764_931_200;
    const cand = twitterTweetToCandidate({
      id: ARTICLE_TWEET_ID,
      url: `https://x.com/4seasDeSoc/status/${ARTICLE_TWEET_ID}`,
      text: BARE_TCO,
      raw_text: { text: BARE_TCO },
      author: { screen_name: "4seasDeSoc", id: "1001", name: "4Seas" },
      replies: 4,
      retweets: 9,
      likes: 37,
      bookmarks: 11,
      quotes: 2,
      views: 1850,
      created_timestamp: createdSec,
      article: {
        id: ARTICLE_ID,
        title: ARTICLE_TITLE,
        preview_text: ARTICLE_PREVIEW,
        content: {
          blocks: [{ text: ARTICLE_PREVIEW }, { text: "Movement habits reshape sensory maps over weeks." }],
        },
      },
    });
    expect(cand).toMatchObject({
      key: `x:${ARTICLE_TWEET_ID}`,
      pf: "x",
      author: "4seasDeSoc",
      authorId: "1001",
      at: createdSec * 1000,
      title: ARTICLE_TITLE,
      text: ARTICLE_PREVIEW,
      views: 1850,
    });
    expect(cand?.metrics).toContainEqual({ kind: "like", count: 37 });
    expect(cand?.text).not.toContain("t.co/");
    expect(cand?.text).not.toContain("/i/article/");
  });

  test("extracts nested GraphQL article_results.result content.blocks and strips bare article links", () => {
    const cand = twitterTweetToCandidate({
      id: ARTICLE_TWEET_ID,
      text: BARE_ARTICLE_URL,
      author: { userName: "4seasDeSoc", id: "1001" },
      article: {
        article_results: {
          result: {
            title: ARTICLE_TITLE,
            content: {
              blocks: [
                { text: "Chronic pain rarely originates where it hurts." },
                { text: "Movement habits reshape sensory maps over weeks." },
              ],
            },
          },
        },
      },
    });
    expect(cand?.title).toBe(ARTICLE_TITLE);
    expect(cand?.text).toContain("Chronic pain rarely originates where it hurts.");
    expect(cand?.text).toContain("Movement habits reshape sensory maps over weeks.");
    expect(cand?.text).not.toContain("t.co/");
    expect(cand?.text).not.toContain("/i/article/");
  });

  test("extracts note_tweet long-form text over truncated tweet.text", () => {
    const fullNote =
      "Long-form residency field notes from Chiang Mai covering somatic posture workshops, protocol sessions, and daily community dinners.";
    const nested = twitterTweetToCandidate({
      id: "1900000000000000001",
      text: "Long-form residency field notes… https://t.co/xyz123",
      author: { userName: "4seasDeSoc", id: "1001" },
      note_tweet: { note_tweet_results: { result: { text: fullNote } } },
    });
    const flat = twitterTweetToCandidate({
      id: "1900000000000000002",
      text: "Truncated…",
      author: { userName: "4seasDeSoc", id: "1001" },
      note_tweet: { text: fullNote },
    });
    expect(nested?.text).toBe(fullNote);
    expect(flat?.text).toBe(fullNote);
  });

  test("extracts X Article title and body in accountPostsJustOne and socialDataTweetToCandidate", async () => {
    const atMs = Date.UTC(2026, 11, 5, 10, 0, 0);
    const win = { fromMs: atMs - 86_400_000, toMs: atMs + 86_400_000 };

    const joaPosts = await accountPostsJustOne(
      "x",
      "1001",
      win,
      "joa-key",
      (async () =>
        Response.json({
          code: 0,
          data: {
            timeline: [
              {
                tweet_id: ARTICLE_TWEET_ID,
                created_at: new Date(atMs).toISOString(),
                text: BARE_TCO,
                author: { rest_id: "1001", screen_name: "4seasDeSoc" },
                favorites: 12,
                views: 420,
                article: {
                  article_results: {
                    result: {
                      title: ARTICLE_TITLE,
                      preview_text: ARTICLE_PREVIEW,
                    },
                  },
                },
              },
            ],
          },
        })) as typeof fetch,
      1000,
    );
    expect(joaPosts).toHaveLength(1);
    expect(joaPosts[0]).toMatchObject({
      key: `x:${ARTICLE_TWEET_ID}`,
      title: ARTICLE_TITLE,
      text: ARTICLE_PREVIEW,
    });
    expect(joaPosts[0]?.text).not.toContain("t.co/");

    const sdEnv: EchoAdapterEnv = {
      keyOf: (p) => (p === "socialdata" ? "sd-key" : undefined),
      timeoutMs: 1000,
      aiBase: "",
      aiModel: "",
      checkHostPublic: async () => true,
      fetcher: (async () =>
        Response.json({
          tweets: [
            {
              id_str: ARTICLE_TWEET_ID,
              tweet_created_at: new Date(atMs).toISOString(),
              full_text: BARE_TCO,
              user: { screen_name: "4seasDeSoc", name: "4Seas" },
              favorite_count: 15,
              views_count: 600,
              article: {
                title: ARTICLE_TITLE,
                content: { blocks: [{ text: ARTICLE_PREVIEW }] },
              },
            },
          ],
        })) as typeof fetch,
    };
    const sdHits = await searchChannel("x", { ...win, query: "4Seas" }, sdEnv);
    expect(sdHits).toHaveLength(1);
    expect(sdHits[0]).toMatchObject({
      key: `x:${ARTICLE_TWEET_ID}`,
      title: ARTICLE_TITLE,
      text: ARTICLE_PREVIEW,
    });
    expect(sdHits[0]?.text).not.toContain("t.co/");
  });
});

describe("FxTwitter enrichment in fetchAccountPosts and inspectExternalUrl", () => {
  test("enriches bare-shortlink timeline tweets via fxtwitter bounded to 4 calls and falls back cleanly on error", async () => {
    const atMs = Date.UTC(2026, 11, 14, 4, 0, 0);
    const win = { fromMs: Date.UTC(2026, 11, 14), toMs: Date.UTC(2026, 11, 14, 8, 0, 0), sourceId: "1001", maxCalls: 1 };
    const fxCalls: string[] = [];

    const env: EchoAdapterEnv = {
      keyOf: (p) => (p === "twitterapi" ? "tw-key" : undefined),
      timeoutMs: 1000,
      aiBase: "",
      aiModel: "",
      fetcher: (async (input) => {
        const url = new URL(String(input));
        if (url.origin === "https://api.twitterapi.io") {
          return Response.json({
            status: "success",
            data: {
              tweets: [
                {
                  id: "201",
                  author: { userName: "4seasDeSoc", id: "1001" },
                  createdAt: new Date(atMs).toISOString(),
                  text: "https://t.co/one",
                },
                {
                  id: "202",
                  author: { userName: "4seasDeSoc", id: "1001" },
                  createdAt: new Date(atMs).toISOString(),
                  text: BARE_ARTICLE_URL,
                },
                {
                  id: "203",
                  author: { userName: "4seasDeSoc", id: "1001" },
                  createdAt: new Date(atMs).toISOString(),
                  text: "Regular community note",
                },
                {
                  id: "204",
                  author: { userName: "4seasDeSoc", id: "1001" },
                  createdAt: new Date(atMs).toISOString(),
                  text: "https://t.co/fail500",
                },
                {
                  id: "205",
                  author: { userName: "4seasDeSoc", id: "1001" },
                  createdAt: new Date(atMs).toISOString(),
                  text: "https://t.co/four",
                },
                {
                  id: "206",
                  author: { userName: "4seasDeSoc", id: "1001" },
                  createdAt: new Date(atMs).toISOString(),
                  text: "https://t.co/five",
                },
              ],
            },
          });
        }
        if (url.origin === "https://api.fxtwitter.com") {
          fxCalls.push(url.pathname);
          if (url.pathname.endsWith("/204")) return new Response("error", { status: 500 });
          const tweetId = url.pathname.split("/").at(-1) ?? "";
          return Response.json({
            code: 200,
            tweet: {
              id: tweetId,
              text: BARE_TCO,
              author: { screen_name: "4seasDeSoc", id: "1001" },
              likes: 22,
              views: 900,
              created_timestamp: Math.floor(atMs / 1000),
              article: {
                title: ARTICLE_TITLE,
                preview_text: ARTICLE_PREVIEW,
              },
            },
          });
        }
        throw new Error(`unexpected origin ${url.origin}`);
      }) as typeof fetch,
    };

    const posts = await fetchAccountPosts("x", "4seasDeSoc", win, env);
    expect(fxCalls).toHaveLength(4);
    expect(fxCalls.every((p) => p.toLowerCase().startsWith("/4seasdesoc/status/"))).toBe(true);
    expect(posts.find((p) => p.key === "x:201")).toMatchObject({
      role: "own",
      title: ARTICLE_TITLE,
      text: ARTICLE_PREVIEW,
    });
    expect(posts.find((p) => p.key === "x:202")).toMatchObject({
      role: "own",
      title: ARTICLE_TITLE,
      text: ARTICLE_PREVIEW,
    });
    expect(posts.find((p) => p.key === "x:203")).toMatchObject({
      role: "own",
      text: "Regular community note",
    });
    expect(posts.find((p) => p.key === "x:204")).toMatchObject({
      role: "own",
      text: "https://t.co/fail500",
    });
    expect(posts.find((p) => p.key === "x:204")?.title).toBeUndefined();
    expect(posts.find((p) => p.key === "x:205")).toMatchObject({
      role: "own",
      title: ARTICLE_TITLE,
      text: ARTICLE_PREVIEW,
    });
    expect(posts.find((p) => p.key === "x:206")?.title).toBeUndefined();
    expect(posts.find((p) => p.key === "x:206")?.text).toBe("https://t.co/five");
  });

  test("inspectExternalUrl resolves X Article via fxtwitter when unconfigured, on TikHub 400, or on bare-shortlink response, and works offline without checkHostPublic", async () => {
    const targetUrl = `https://x.com/4seasDeSoc/status/${ARTICLE_TWEET_ID}`;
    const fxPayload = {
      code: 200,
      tweet: {
        id: ARTICLE_TWEET_ID,
        url: targetUrl,
        text: BARE_TCO,
        author: { screen_name: "4seasDeSoc", id: "1001" },
        likes: 41,
        retweets: 7,
        replies: 3,
        views: 2100,
        created_timestamp: 1_764_931_200,
        article: {
          id: ARTICLE_ID,
          title: ARTICLE_TITLE,
          preview_text: ARTICLE_PREVIEW,
        },
      },
    };

    const unconfiguredEnv: EchoAdapterEnv = {
      keyOf: () => undefined,
      timeoutMs: 1000,
      aiBase: "",
      aiModel: "",
      fetcher: (async (input) => {
        const url = new URL(String(input));
        if (url.origin === "https://api.fxtwitter.com") return Response.json(fxPayload);
        return new Response("<html></html>", { status: 200 });
      }) as typeof fetch,
    };
    await expect(inspectExternalUrl("http://127.0.0.1:8080/private", unconfiguredEnv)).rejects.toMatchObject({
      word: "blocked",
    } satisfies Partial<SvcFailure>);
    await expect(inspectExternalUrl("http://localhost:8080/private", unconfiguredEnv)).rejects.toMatchObject({
      word: "blocked",
    } satisfies Partial<SvcFailure>);

    const allowXHost = async (host: string): Promise<boolean> => host === "x.com";
    const unconfiguredGot = await inspectExternalUrl(targetUrl, { ...unconfiguredEnv, checkHostPublic: allowXHost });
    expect(unconfiguredGot).toMatchObject({
      key: `x:${ARTICLE_TWEET_ID}`,
      title: ARTICLE_TITLE,
      text: ARTICLE_PREVIEW,
      views: 2100,
    });
    expect(unconfiguredGot.metrics).toContainEqual({ kind: "like", count: 41 });

    const tikhub400Env: EchoAdapterEnv = {
      keyOf: (p) => (p === "tikhub" ? "th-key" : undefined),
      timeoutMs: 1000,
      aiBase: "",
      aiModel: "",
      checkHostPublic: allowXHost,
      fetcher: (async (input) => {
        const url = new URL(String(input));
        if (url.origin === "https://api.tikhub.io") {
          return new Response(JSON.stringify({ detail: "Bad Request on X Article" }), { status: 400 });
        }
        if (url.origin === "https://api.fxtwitter.com") return Response.json(fxPayload);
        throw new Error(`unexpected ${url.href}`);
      }) as typeof fetch,
    };
    const tikhubRecovered = await inspectExternalUrl(targetUrl, tikhub400Env);
    expect(tikhubRecovered).toMatchObject({
      key: `x:${ARTICLE_TWEET_ID}`,
      title: ARTICLE_TITLE,
      text: ARTICLE_PREVIEW,
    });

    const barePaidEnv: EchoAdapterEnv = {
      keyOf: (p) => (p === "twitterapi" ? "tw-key" : undefined),
      timeoutMs: 1000,
      aiBase: "",
      aiModel: "",
      checkHostPublic: allowXHost,
      fetcher: (async (input) => {
        const url = new URL(String(input));
        if (url.origin === "https://api.twitterapi.io") {
          return Response.json({
            status: "success",
            data: {
              tweets: [
                {
                  id: ARTICLE_TWEET_ID,
                  text: BARE_TCO,
                  author: { userName: "4seasDeSoc", id: "1001" },
                  likeCount: 41,
                  viewCount: 2100,
                },
              ],
            },
          });
        }
        if (url.origin === "https://api.fxtwitter.com") return Response.json(fxPayload);
        throw new Error(`unexpected ${url.href}`);
      }) as typeof fetch,
    };
    const bareEnriched = await inspectExternalUrl(targetUrl, barePaidEnv);
    expect(bareEnriched).toMatchObject({
      key: `x:${ARTICLE_TWEET_ID}`,
      title: ARTICLE_TITLE,
      text: ARTICLE_PREVIEW,
      views: 2100,
    });
  });
});

describe("Historical bare-shortlink X mention self-healing in echoProvider", () => {
  let dir = "";
  let storage: Storage | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pol-echo-x-heal-"));
  });

  afterEach(() => {
    storage?.close();
    storage = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  async function makeActor() {
    const secret = randomSecretKey();
    const rot = randomRotationSecret("p256");
    const genesis = await createGenesis({
      rotation: rotationKey("p256", rot),
      zuKeys: [toMultikey(publicKeyOf(secret))],
    });
    return { did: genesis.did, signer: secretKeySigner(secret) };
  }

  async function putSignedRecord(
    store: Storage,
    actor: { readonly did: string; readonly signer: ReturnType<typeof secretKeySigner> },
    city: string,
    type: string,
    key: string,
    body: ValueMap,
    at: number,
  ): Promise<void> {
    const bCid = bodyCid(body);
    const header = await signRecord({ by: actor.did, to: city, type, key, at, prev: [], body: bCid }, actor.signer);
    const person = store.person(actor.did);
    person.put(recordCid(header), encode(header), header);
    person.putBody(bCid, encode(body));
  }

  test("repairBareXMentions heals multi-target bare shortlinks with zero paid quota, caps at 4 keys/pass, attempts each key once, and updates snapshot", async () => {
    const cityActor = await makeActor();
    const coord = await makeActor();
    const city = cityActor.did;
    const dec5 = Date.UTC(2026, 11, 5, 12, 0, 0);
    const dec19 = Date.UTC(2026, 11, 19, 12, 0, 0);

    storage = new Storage(dir, { now: () => dec19 });
    const roles = new Map<string, Set<"coordinator" | "curator">>([[coord.did, new Set(["coordinator"])]]);
    const cityState = {
      residents: new Set([coord.did]),
      roles,
      seatDids: new Map(),
      openSeats: new Map(),
    } as unknown as CityState;
    const cities: HostCitiesFace = {
      state: () => cityState,
      terms: () => [],
      card: () => ({ name: "ZuChiangMai", about: "Test city" }) as ReturnType<HostCitiesFace["card"]>,
    };

    await putSignedRecord(
      storage,
      coord,
      city,
      SOCIAL_ENTITY_TYPE,
      "ent-4seas",
      {
        name: "4Seas",
        since: dec5 - 86_400_000,
        accounts: [],
        removed: false,
      },
      dec5 - 1000,
    );
    await putSignedRecord(
      storage,
      coord,
      city,
      "echo/watch",
      "ent-4seas",
      {
        kind: "creator",
        title: "4Seas",
        terms: ["4Seas"],
        handles: [{ pf: "x", handle: "4seasDeSoc", mode: "auto" }],
      },
      dec5,
    );

    const stateStore = fileEchoStateStore(dir, city);
    const keyStore = cityKeys(dir, city);
    stateStore.putCursor?.("x:4seasdesoc", { sinceAt: dec19, lastFetchedAt: dec19, sourceId: "1001" });

    for (const target of ["ent-4seas", "ev-bodywork"]) {
      stateStore.upsertMention({
        target,
        targets: ["ent-4seas", "ev-bodywork"],
        key: `x:${ARTICLE_TWEET_ID}`,
        url: `https://x.com/4seasDeSoc/status/${ARTICLE_TWEET_ID}`,
        pf: "x",
        via: "search",
        by: city,
        role: "own",
        ai: "y",
        author: "4seasDeSoc",
        at: dec5,
        updatedAt: dec5,
        quote: BARE_TCO,
      });
    }

    for (const [id, quote] of [
      ["3002", BARE_ARTICLE_URL],
      ["3003", "https://t.co/failOnce"],
      ["3004", "https://t.co/fourthKey"],
      ["3005", "https://t.co/fifthKey"],
    ] as const) {
      stateStore.upsertMention({
        target: "ent-4seas",
        key: `x:${id}`,
        url: `https://x.com/4seasDeSoc/status/${id}`,
        pf: "x",
        via: "search",
        by: city,
        role: "own",
        ai: "y",
        author: "4seasDeSoc",
        at: dec5,
        updatedAt: dec5,
        quote,
      });
    }

    const longBody = `${ARTICLE_PREVIEW} ${"Detailed somatic observation from the workshop floor. ".repeat(6)}`.trim();
    const fxRequestedIds: string[] = [];
    const is = (asker: string | undefined, who: Who): boolean =>
      who === "anyone" || (who === "coordinator" ? asker === coord.did : asker === coord.did);

    const svc = echoProvider({
      city,
      config: validConfig(),
      keyStore,
      stateStore,
      storage,
      cities,
      root: dir,
      now: () => dec19,
      is,
      fetcher: (async (input) => {
        const url = new URL(String(input));
        if (url.origin === "https://api.fxtwitter.com") {
          const tweetId = url.pathname.split("/").at(-1) ?? "";
          fxRequestedIds.push(tweetId);
          if (tweetId === "3003") return new Response("upstream error", { status: 502 });
          return Response.json({
            code: 200,
            tweet: {
              id: tweetId,
              url: `https://x.com/4seasDeSoc/status/${tweetId}`,
              text: BARE_TCO,
              author: { screen_name: "4seasDeSoc", id: "1001" },
              likes: 19,
              views: 740,
              created_timestamp: Math.floor(dec5 / 1000),
              article: {
                id: ARTICLE_ID,
                title: ARTICLE_TITLE,
                preview_text: longBody,
              },
            },
          });
        }
        throw new Error(`unexpected ${url.href}`);
      }) as typeof fetch,
    });

    await svc.repairBareXMentions();

    expect(fxRequestedIds).toHaveLength(4);
    expect(fxRequestedIds.filter((id) => id === ARTICLE_TWEET_ID)).toHaveLength(1);
    expect(stateStore.usageOf("2026-12")).toBe(0);

    for (const target of ["ent-4seas", "ev-bodywork"]) {
      const healed = stateStore.getMention(target, `x:${ARTICLE_TWEET_ID}`);
      expect(healed?.title).toBe(ARTICLE_TITLE);
      expect(healed?.quote).toBe(longBody.slice(0, 200));
      expect(healed?.quote?.length).toBeLessThanOrEqual(200);
      expect(healed?.quote).not.toContain("t.co/");
    }

    const snapRes = (await svc.call("snapshot", { zone: "480" }, { to: city })) as { snapshot: string };
    const snap = JSON.parse(snapRes.snapshot) as HostEchoSnapshotPayload;
    const report = new Map(snap.echo.watchReports).get("ent-4seas");
    const confirmedPost = report?.confirmed.find((m) => m.key === `x:${ARTICLE_TWEET_ID}`);
    expect(confirmedPost?.title).toBe(ARTICLE_TITLE);
    expect(confirmedPost?.quote).not.toContain("t.co/");
    if (report?.kind === "creator") {
      const work = report.works.find((w) => w.key === `x:${ARTICLE_TWEET_ID}`);
      expect(work?.title).toBe(ARTICLE_TITLE);
    }

    await svc.syncDue();

    expect(fxRequestedIds).toHaveLength(5);
    expect(fxRequestedIds.filter((id) => id === "3003")).toHaveLength(1);
    expect(stateStore.getMention("ent-4seas", "x:3005")?.title).toBe(ARTICLE_TITLE);
  });
});
