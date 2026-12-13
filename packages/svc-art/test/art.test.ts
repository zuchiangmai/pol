import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blobPath, madeBlobs, Storage, SvcFailure } from "@pol/host";
import {
  type ArtOptions,
  artMeter,
  artProvider,
  Config,
  description,
  type Illustrator,
  imageType,
  openrouter,
  openrouterProber,
  type Picture,
} from "@pol/svc-art";
import { CityServiceHub, defaultCityRoutes, KeyProbe, KeyState, type KeyStore, memoryQuota, ProviderError, type Who } from "@pol/svc-kit";
import { Cid, RAW, retOf, valueProblem } from "@pol/zu";
import { afterEach, beforeEach, expect, test } from "vitest";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ANA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BEN = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const COORD = "did:zu:dddddddddddddddddddddddd";
const roles: Record<string, Who[]> = { [ANA]: ["resident"], [COORD]: ["resident", "coordinator"] };
const is = (asker: string | undefined, who: Who) => who === "anyone" || (asker !== undefined && (roles[asker] ?? []).includes(who));

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const png = (i: number) => new Uint8Array([...PNG, i]);

const config = (over: Record<string, unknown> = {}): Config => {
  const read = Config["~standard"].validate(over);
  if ("issues" in read && read.issues) throw new Error(String(read.issues[0]?.message));
  return (read as { value: Config }).value;
};

const words = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof SvcFailure ? e.word : String(e)),
  );

function fake(draw: (i: number, key: string) => Promise<Picture> | Picture = (i) => ({ bytes: png(i), mime: "image/png" })) {
  let i = 0;
  const seen: { prompt: string; aspect: string; user: string }[] = [];
  const illustrator: Illustrator & { seen: typeof seen } = {
    provider: "OpenRouter",
    model: "fake-image",
    seen,
    async draw(req, key) {
      seen.push(req);
      return draw(i++, key);
    },
  };
  return illustrator;
}

function provider(over: Partial<ArtOptions> = {}, conf: Record<string, unknown> = {}) {
  const kept: Uint8Array[] = [];
  const c = config(conf);
  const { meter } = memoryQuota(over.now).register(artMeter(c));
  const p = artProvider({
    config: c,
    meter,
    city: CITY,
    keys: new KeyState("or-test"),
    ...(over.hub ? {} : { illustrator: fake() }),
    keep: async (picture) => {
      kept.push(picture.bytes);
      return Cid.of(RAW, picture.bytes);
    },
    is,
    ...over,
  });
  return Object.assign(p, { kept });
}

test("a resident starts a round of four and gets each picture as a blob's CID; the provider hears a stand-in, never the DID", async () => {
  const illustrator = fake();
  const p = provider({ illustrator });
  expect([p.allows?.(ANA), p.allows?.(BEN), p.allows?.(undefined)]).toEqual([true, false, false]);
  const { job } = await p.call("start", { prompt: " 海边的灯塔，蓝色与橙色 ", n: 4 }, { asker: ANA, to: CITY });
  expect(await words(p.call("start", { prompt: "x" }, { asker: ANA, to: CITY }))).toBe("busy");
  await p.idle();
  const got = await p.call("get", { job: job as string }, { asker: ANA, to: CITY });
  expect(got).toMatchObject({ done: true, drawn: 4, model: "fake-image" });
  expect(valueProblem(retOf(description, "get"), got, "output")).toBeUndefined();
  const pictures = got.pictures as { ref: Cid; mime: string; size: number }[];
  expect(pictures.map((x) => [x.ref.toString(), x.mime, x.size])).toEqual(
    [0, 1, 2, 3].map((i) => [Cid.of(RAW, png(i)).toString(), "image/png", PNG.length + 1]),
  );
  expect(illustrator.seen).toHaveLength(4);
  expect(illustrator.seen[0]).toMatchObject({ prompt: "海边的灯塔，蓝色与橙色", aspect: "1:1" });
  expect(illustrator.seen[0]?.user).toMatch(/^[0-9a-f]{16}$/);
  expect(JSON.stringify(illustrator.seen)).not.toContain(ANA);
  expect(await words(p.call("get", { job: job as string }, { asker: COORD, to: CITY }))).toBe("gone");
});

test("limits: the prompt, n, aspect, pictures a person and the city may have a day, rounds running at once", async () => {
  let t = 0;
  const p = provider({ now: () => t }, { perDay: 6, cityPerDay: 8, maxChars: 10, running: 1 });
  const as = { asker: ANA, to: CITY };
  expect(await words(p.call("start", { prompt: "  " }, as))).toBe("bad");
  expect(await words(p.call("start", { prompt: "x".repeat(11) }, as))).toBe("big");
  expect(await words(p.call("start", { prompt: "x", n: 5 }, as))).toBe("bad");
  expect(await words(p.call("start", { prompt: "x", n: 0 }, as))).toBe("bad");
  expect(await words(p.call("start", { prompt: "x", aspect: "5:7" }, as))).toBe("bad");
  expect(await words(p.call("start", { prompt: "x", n: 4, aspect: "16:9" }, as))).toBe("ok");
  await p.idle();
  expect(await words(p.call("start", { prompt: "x", n: 4 }, as))).toBe("full");
  expect(await words(p.call("start", { prompt: "x", n: 2 }, as))).toBe("ok");
  await p.idle();
  expect(await words(p.call("start", { prompt: "x", n: 3 }, { asker: COORD, to: CITY }))).toBe("full");
  t = 86_400_000;
  expect(await words(p.call("start", { prompt: "x", n: 4 }, as))).toBe("ok");
  expect(await words(p.call("start", { prompt: "x" }, { asker: COORD, to: CITY }))).toBe("busy");
  await p.idle();
});

test("a provider's failure ends the round with what was drawn; 402 marks the key empty and the next round is refused at once", async () => {
  const keys = new KeyState("or-test", () => 5);
  let probed = 0;
  const p = provider({
    keys,
    probe: async () => void probed++,
    illustrator: fake((i) => {
      if (i === 1) throw new ProviderError("OpenRouter", 402, "Insufficient credits");
      return { bytes: png(i), mime: "image/png" };
    }),
  });
  const { job } = await p.call("start", { prompt: "x", n: 4 }, { asker: ANA, to: CITY });
  await p.idle();
  const got = await p.call("get", { job: job as string }, { asker: ANA, to: CITY });
  expect(got).toMatchObject({ done: true, drawn: 1, failed: "this city's OpenRouter account has no balance (402)" });
  expect(keys.get()).toMatchObject({ key: "empty", failed: { word: "busy", status: 402, at: 5 } });
  const refused = await p.call("start", { prompt: "x" }, { asker: ANA, to: CITY }).catch((e: SvcFailure) => e);
  expect([refused instanceof SvcFailure && refused.word, (refused as Error).message]).toEqual([
    "busy",
    "this city's OpenRouter account has no balance",
  ]);
  expect(probed).toBe(1);
});

test("OpenRouter's 403 is a refused prompt or model, not a bad key; what is not a picture is not kept", async () => {
  const keys = new KeyState("or-test");
  keys.worked();
  const flagged = provider({ keys, illustrator: fake(() => Promise.reject(new ProviderError("OpenRouter", 403, "flagged"))) });
  const { job } = await flagged.call("start", { prompt: "x" }, { asker: ANA, to: CITY });
  await flagged.idle();
  expect(await flagged.call("get", { job: job as string }, { asker: ANA, to: CITY })).toMatchObject({
    failed: "OpenRouter would not draw this prompt with this model (403)",
  });
  expect(keys.get().key).toBe("ok");

  const svg = new TextEncoder().encode("<svg onload='alert(1)'/>");
  for (const bytes of [svg, new Uint8Array(9_000).fill(0x89)]) {
    const p = provider({ illustrator: fake(() => ({ bytes, mime: "image/png" })) }, { maxBytes: 8_192 });
    const started = await p.call("start", { prompt: "x" }, { asker: ANA, to: CITY });
    await p.idle();
    expect(await p.call("get", { job: started.job as string }, { asker: ANA, to: CITY })).toMatchObject({ done: true, drawn: 0 });
    expect(p.kept).toHaveLength(0);
  }
  expect([imageType(PNG), imageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), imageType(svg)]).toEqual([
    "image/png",
    "image/jpeg",
    undefined,
  ]);
  const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]);
  expect(imageType(webp)).toBe("image/webp");
});

test("OpenRouter: the request to its image API, the picture read back, and one too large or not a picture refused", async () => {
  const sent: { url: string; body: Record<string, unknown>; auth: string }[] = [];
  const answers = [
    new Response(JSON.stringify({ created: 1, data: [{ b64_json: Buffer.from(png(7)).toString("base64"), media_type: "image/png" }] })),
    new Response(JSON.stringify({ data: [{ b64_json: Buffer.from("<svg/>").toString("base64"), media_type: "image/svg+xml" }] })),
    new Response(JSON.stringify({ data: [{ b64_json: "A".repeat(20_000) }] })),
    new Response(JSON.stringify({ data: [] })),
  ];
  const fetcher = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)), auth: new Headers(init.headers).get("authorization") ?? "" });
    return answers.shift() as Response;
  }) as typeof fetch;
  const illustrator = openrouter("https://openrouter.ai/api/v1/", "google/gemini-2.5-flash-image", {
    resolution: "1K",
    timeoutMs: 1000,
    maxBytes: 8_192,
    fetcher,
  });
  const req = { prompt: "灯塔", aspect: "3:4", user: "0123456789abcdef" };
  expect(await illustrator.draw(req, "or-secret")).toEqual({ bytes: png(7), mime: "image/png" });
  expect(sent[0]).toEqual({
    url: "https://openrouter.ai/api/v1/images",
    auth: "Bearer or-secret",
    body: {
      model: "google/gemini-2.5-flash-image",
      prompt: "灯塔",
      n: 1,
      aspect_ratio: "3:4",
      resolution: "1K",
      response_format: "b64_json",
      user: "0123456789abcdef",
    },
  });
  for (const why of ["not a PNG, JPEG or WebP", "larger than the host keeps", "has no picture"]) {
    await expect(illustrator.draw(req, "or-secret")).rejects.toThrow(why);
  }
});

test("OpenRouter's key probe: the key's credit left is the balance in US dollars; none left is empty; no limit tells none", async () => {
  const answers = [
    { data: { label: "city", limit: 10, limit_remaining: 3.5, usage: 6.5 } },
    { data: { limit: null, limit_remaining: null, usage: 1 } },
    { data: { limit: 5, limit_remaining: 0, usage: 5 } },
  ];
  const asked: string[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    asked.push(`${url} ${new Headers(init.headers).get("authorization")}`);
    const next = answers.shift();
    return next ? new Response(JSON.stringify(next)) : new Response('{"error":{"message":"No auth"}}', { status: 401 });
  }) as typeof fetch;
  const keys = new KeyState("or-secret", () => 3);
  const probe = new KeyProbe(keys, openrouterProber("https://openrouter.ai/api/v1", fetcher), { probeMs: 0 });
  await probe.now();
  expect(keys.get()).toEqual({ key: "ok", at: 3, from: "host", probed: 3, balance: "3.5", currency: "USD" });
  await probe.now();
  expect(keys.get()).toEqual({ key: "ok", at: 3, from: "host", probed: 3 });
  await probe.now();
  expect(keys.get()).toMatchObject({ key: "empty", balance: "0", currency: "USD" });
  await probe.now();
  expect(keys.get().key).toBe("invalid");
  expect(asked[0]).toBe("https://openrouter.ai/api/v1/key Bearer or-secret");
});

test("state and key: the standard shape, for coordinators; the city's key is kept under openrouter", async () => {
  const kept = new Map<string, string>();
  const store: KeyStore = { read: (s) => kept.get(s), write: (s, k) => void (k === undefined ? kept.delete(s) : kept.set(s, k)) };
  const keys = new KeyState(undefined);
  const p = provider({ keys, store });
  expect([p.allows?.(ANA), p.allows?.(COORD)]).toEqual([false, true]);
  expect(await words(p.call("start", { prompt: "x" }, { asker: COORD, to: CITY }))).toBe("busy");
  const state = await p.call("state", {}, { asker: COORD, to: CITY });
  expect(state).toEqual({ key: "missing", at: 0, from: "", probed: 0, provider: "OpenRouter", model: "fake-image" });
  expect(valueProblem(retOf(description, "state"), state, "output")).toBeUndefined();
  expect(await words(p.call("state", {}, { asker: ANA, to: CITY }))).toBe("deny");
  const answer = await p.call("key", { key: "or-city" }, { asker: COORD, to: CITY });
  expect(answer).toMatchObject({ key: "unknown", from: "city" });
  expect(JSON.stringify(answer)).not.toContain("or-city");
  expect(kept.get("openrouter")).toBe("or-city");
  expect(p.allows?.(ANA)).toBe(true);
});

test("the config's defaults; a resolution OpenRouter does not name fails at load", () => {
  const c = config();
  expect([
    c.base,
    c.model.get(),
    c.keyEnv,
    c.who.get(),
    c.perDay.get(),
    c.cityPerDay.get(),
    c.maxPictures.get(),
    c.running.get(),
    c.resolution.get(),
    c.keepMs.get(),
  ]).toEqual([
    "https://openrouter.ai/api/v1",
    "openai/gpt-image-2.5-sunburst",
    "OPENROUTER_API_KEY",
    "resident",
    12,
    80,
    4,
    2,
    "1K",
    86_400_000,
  ]);
  expect(() => config({ resolution: "8K" })).toThrow(/one of/);
  expect(() => config({ probeMs: 10 })).toThrow();
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-art-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("pictures are blobs the host holds, marked under art/; one no record refers to is discarded after keepMs", () => {
  const storage = new Storage(dir);
  try {
    const drawn = madeBlobs(storage, "art");
    const a = drawn.put(png(1), 1_000);
    const c = drawn.put(png(3), 50_000);
    expect(readFileSync(blobPath(dir, a))).toEqual(Buffer.from(png(1)));
    expect(readFileSync(join(dir, "art", a.toString()), "utf8")).toBe("1000");
    drawn.sweep(40_000 - 30_000);
    expect([a, c].map((cid) => existsSync(blobPath(dir, cid)))).toEqual([false, true]);
    drawn.sweep(100_000 - 30_000);
    expect(existsSync(blobPath(dir, c))).toBe(false);
  } finally {
    storage.close();
  }
});

test("the OpenRouter key report never describes a separate OpenAI route", async () => {
  const hub = new CityServiceHub({ root: dir, city: CITY, env: { OPENAI_API_KEY: "fixture" } });
  const p = provider({ hub, keys: new KeyState(undefined) });
  expect(await p.call("state", {}, { asker: COORD, to: CITY })).toMatchObject({
    key: "missing",
    provider: "OpenRouter",
    model: "openai/gpt-image-2.5-sunburst",
  });
});

test("artProvider accepts hub-routed OpenAI keys when no OpenRouter key is configured", async () => {
  const hub = new CityServiceHub({ root: dir, city: CITY, env: { OPENAI_API_KEY: "oa-art-secret" } });
  hub.saveRoutes({ ...defaultCityRoutes(), art: { provider: "openai", model: "gpt-image-1" } });
  const keysSeen: string[] = [];
  const p = provider({
    keys: new KeyState(undefined),
    hub,
    illustrator: fake((i, key) => {
      keysSeen.push(key);
      return { bytes: png(i), mime: "image/png" };
    }),
  });
  expect(p.allows?.(ANA)).toBe(true);
  const { job } = await p.call("start", { prompt: "night market lantern" }, { asker: ANA, to: CITY });
  await p.idle();
  const got = await p.call("get", { job: job as string }, { asker: ANA, to: CITY });
  expect(got).toMatchObject({ done: true, drawn: 1 });
  expect(keysSeen).toEqual(["oa-art-secret"]);
});
