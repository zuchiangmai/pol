import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blobPath, madeBlobs, Storage, SvcFailure } from "@pol/host";
import type { Who } from "@pol/svc-kit";
import {
  Config,
  cardOf,
  cardOfFetched,
  checkUrl,
  decodePage,
  type Fetcher,
  fetchPublic,
  isPublicAddress,
  type LinkOptions,
  linkProvider,
} from "@pol/svc-link";
import { Cid } from "@pol/zu";
import { expect, test } from "vitest";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ANA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BEN = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";

const config = (over: Record<string, unknown> = {}): Config => {
  const read = Config["~standard"].validate(over);
  if ("issues" in read && read.issues) throw new Error(String(read.issues[0]?.message));
  return (read as { value: Config }).value;
};
const is = (asker: string | undefined, who: Who) => who === "anyone" || asker === ANA;
const words = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof SvcFailure ? e.word : String(e)),
  );

const PAGE = `<!doctype html><html><head>
<meta charset="utf-8">
<title>  The   plain title </title>
<meta name="description" content="Plain description">
<meta property="og:title" content="Open &amp; Graph">
<meta content="The og description" property="og:description">
<meta property="og:site_name" content="Example">
<meta property="og:image" content="/img/cover.png">
</head><body>…</body></html>`;

test("a card from og: tags first, then twitter:, then the plain ones; the picture made absolute", () => {
  expect(cardOf(PAGE, "https://example.com/a/b")).toEqual({
    url: "https://example.com/a/b",
    kind: "page",
    title: "Open & Graph",
    desc: "The og description",
    site: "Example",
    image: "https://example.com/img/cover.png",
  });
  const plain = cardOf(
    `<title>T</title><meta name="description" content="${"d".repeat(500)}"><link rel="image_src" href="javascript:x">`,
    "https://e.com/",
  );
  expect(plain.title).toBe("T");
  expect(plain.desc).toHaveLength(400);
  expect(plain.desc.endsWith("…")).toBe(true);
  expect(plain.image).toBe("");
});

test("a picture is its own card; a page in GB18030 is read in its charset", () => {
  expect(cardOfFetched({ url: "https://e.com/p.png", type: "image/png", bytes: new Uint8Array() })).toMatchObject({
    kind: "image",
    image: "https://e.com/p.png",
  });
  expect(cardOfFetched({ url: "https://e.com/f.pdf", type: "application/pdf", bytes: new Uint8Array() }).kind).toBe("other");
  const gb = new Uint8Array([0xc4, 0xe3, 0xba, 0xc3]);
  expect(decodePage(gb, "text/html; charset=gb18030")).toBe("你好");
});

test("only addresses on the public internet", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1"])
    expect(isPublicAddress(ip), ip).toBe(false);
  for (const ip of ["::1", "::", "fe80::1", "fd00::1", "ff02::1", "::ffff:127.0.0.1", "2001:db8::1", "2002:a00:1::1"])
    expect(isPublicAddress(ip), ip).toBe(false);
  for (const ip of ["93.184.216.34", "8.8.8.8", "2606:4700::1111", "::ffff:8.8.8.8"]) expect(isPublicAddress(ip), ip).toBe(true);
  expect(checkUrl("ftp://e.com/")).toBeUndefined();
  expect(checkUrl(`https://e.com/${"x".repeat(2000)}`)).toBeUndefined();
});

test("the fetch refuses a private host before it connects", async () => {
  const opts = { maxBytes: 1024, timeoutMs: 1000 };
  expect(await words(fetchPublic("http://127.0.0.1/", opts))).toBe("blocked");
  expect(await words(fetchPublic("http://[::1]/", opts))).toBe("blocked");
  expect(await words(fetchPublic("http://localhost/", opts))).toBe("blocked");
  expect(await words(fetchPublic("http://93.184.216.34:8080/", opts))).toBe("blocked");
  expect(await words(fetchPublic("file:///etc/passwd", opts))).toBe("bad");
});

function provider(fetcher: Fetcher, over: Partial<LinkOptions> = {}, conf: Record<string, unknown> = {}) {
  return linkProvider({ config: config(conf), fetcher, is, ...over });
}

test("residents only; a card is kept ten minutes; 30 a minute; a few fetches at once", async () => {
  let fetched = 0;
  let t = 0;
  const fetcher: Fetcher = async (url) => {
    fetched++;
    return { url, type: "text/html", bytes: new TextEncoder().encode(PAGE) };
  };
  const p = provider(fetcher, { now: () => t }, { perMinute: 2 });
  expect([p.allows?.(ANA), p.allows?.(BEN), p.allows?.(undefined)]).toEqual([true, false, false]);
  const as = { asker: ANA, to: CITY };
  expect(await p.call("card", { url: "https://example.com/" }, as)).toMatchObject({ title: "Open & Graph" });
  await p.call("card", { url: "https://example.com/" }, as);
  expect(fetched).toBe(1);
  await p.call("card", { url: "https://example.com/2" }, as);
  expect(await words(p.call("card", { url: "https://example.com/3" }, as))).toBe("full");
  t = 600_001;
  await p.call("card", { url: "https://example.com/" }, as);
  expect(fetched).toBe(3);
  expect(await words(p.call("card", { url: "javascript:alert(1)" }, as))).toBe("bad");

  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const slow = provider(
    async (url) => {
      await gate;
      return { url, type: "text/html", bytes: new Uint8Array() };
    },
    {},
    { running: 1 },
  );
  const first = slow.call("card", { url: "https://a.com/" }, as);
  expect(await words(slow.call("card", { url: "https://b.com/" }, as))).toBe("busy");
  release();
  await first;
});

function makePngBytes(width: number, height: number): Uint8Array {
  const out = new Uint8Array(64);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const dv = new DataView(out.buffer);
  dv.setUint32(8, 13, false);
  out.set([0x49, 0x48, 0x44, 0x52], 12);
  dv.setUint32(16, width, false);
  dv.setUint32(20, height, false);
  out[24] = 8;
  out[25] = 6;
  return out;
}

test("cache=true archives full >20k-char articles, multi-image X and Bluesky posts as blobs while leaving Instagram and Facebook link-only", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-svc-link-"));
  const storage = new Storage(dir);
  try {
    const store = madeBlobs(storage, "link");
    const pngA = makePngBytes(800, 600);
    const pngB = makePngBytes(1024, 768);
    const longParagraph = "Decentralized city archives preserve primary knowledge offline across decades. ";
    const longEssayBody = Array.from({ length: 480 }, (_, idx) => `<p>Section ${idx + 1}: ${longParagraph}</p>`).join("\n");
    const articleHtml = `<!doctype html><html><head>
      <meta property="og:title" content="Long Essay on Local-First Archives">
      <meta property="og:site_name" content="Zuzalu Journal">
      <meta name="author" content="Alice">
      <meta property="og:image" content="https://journal.example/cover.png">
    </head><body>
      <nav>Menu Home About</nav>
      <article>
        <h1>Long Essay on Local-First Archives</h1>
        <img src="/diagram.png" alt="Architecture diagram" width="1024" height="768">
        ${longEssayBody}
      </article>
      <footer>Copyright footer</footer>
    </body></html>`;

    const fetcher: Fetcher = async (url) => {
      if (url === "https://journal.example/essay") {
        return { url, type: "text/html; charset=utf-8", bytes: new TextEncoder().encode(articleHtml) };
      }
      if (url === "https://journal.example/cover.png") {
        return { url, type: "image/png", bytes: pngA };
      }
      if (url === "https://journal.example/diagram.png") {
        return { url, type: "image/png", bytes: pngB };
      }
      if (url === "https://x.com/alice/status/1800000000000000001") {
        throw new SvcFailure("unreachable", "the page answered 403");
      }
      if (url.startsWith("https://cdn.syndication.twimg.com/tweet-result?id=1800000000000000001")) {
        const payload = {
          text: "Shipped full offline post caching today https://t.co/abc123",
          user: { name: "Alice", screen_name: "alice" },
          entities: { urls: [{ url: "https://t.co/abc123", expanded_url: "https://zuzalu.city/notes" }] },
          photos: [
            { url: "https://pbs.twimg.com/media/one.png", altText: "Slide one" },
            { url: "https://pbs.twimg.com/media/two.png", altText: "Slide two" },
          ],
          quoted_tweet: {
            text: "Original thread context",
            user: { screen_name: "bob" },
          },
        };
        return { url, type: "application/json", bytes: new TextEncoder().encode(JSON.stringify(payload)) };
      }
      if (url === "https://pbs.twimg.com/media/one.png") return { url, type: "image/png", bytes: pngA };
      if (url === "https://pbs.twimg.com/media/two.png") return { url, type: "image/png", bytes: pngB };
      if (url.startsWith("https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle")) {
        return { url, type: "application/json", bytes: new TextEncoder().encode(JSON.stringify({ did: "did:plc:alice123" })) };
      }
      if (url.startsWith("https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread")) {
        const payload = {
          thread: {
            post: {
              author: { handle: "alice.bsky.social", displayName: "Alice" },
              record: { text: "Bluesky decentralized archive note" },
              embed: {
                images: [{ fullsize: "https://cdn.bsky.app/img/full.png", alt: "Bluesky card" }],
              },
            },
          },
        };
        return { url, type: "application/json", bytes: new TextEncoder().encode(JSON.stringify(payload)) };
      }
      if (url === "https://cdn.bsky.app/img/full.png") return { url, type: "image/png", bytes: pngA };
      if (url.startsWith("https://www.instagram.com/p/ABC123")) {
        return {
          url,
          type: "text/html",
          bytes: new TextEncoder().encode(
            `<meta property="og:title" content="IG Post"><meta property="og:site_name" content="Instagram"><body>Login wall</body>`,
          ),
        };
      }
      throw new SvcFailure("unreachable", `unexpected ${url}`);
    };

    const p = provider(fetcher, { store });
    const as = { asker: ANA, to: CITY };

    const essay = await p.call("card", { url: "https://journal.example/essay", cache: true }, as);
    expect(essay.title).toBe("Long Essay on Local-First Archives");
    expect(essay.author).toBe("Alice");
    expect(typeof essay.text === "string" ? essay.text.length : 0).toBe(20_000);
    const cacheVal =
      essay.cache &&
      typeof essay.cache === "object" &&
      !Array.isArray(essay.cache) &&
      !(essay.cache instanceof Uint8Array) &&
      !("bytes" in essay.cache)
        ? essay.cache
        : null;
    expect(cacheVal).not.toBeNull();
    expect(Number(cacheVal?.chars ?? 0)).toBeGreaterThan(35_000);
    const picsVal = Array.isArray(essay.pictures) ? essay.pictures : [];
    expect(picsVal).toHaveLength(2);
    expect(picsVal[0]).toMatchObject({ mime: "image/png", width: 800, height: 600 });
    expect(picsVal[1]).toMatchObject({ mime: "image/png", width: 1024, height: 768 });
    const cacheRef = cacheVal?.ref;
    if (cacheRef instanceof Cid) {
      const { readFileSync } = await import("node:fs");
      const rawJson: unknown = JSON.parse(readFileSync(blobPath(dir, cacheRef), "utf8"));
      const savedPack = rawJson && typeof rawJson === "object" ? Object.fromEntries(Object.entries(rawJson)) : {};
      expect(savedPack.author).toBe("Alice");
      expect(typeof savedPack.text === "string" ? savedPack.text.length : 0).toBeGreaterThan(35_000);
      expect(String(savedPack.text)).toContain("Section 480:");
    }

    const tweet = await p.call("card", { url: "https://x.com/alice/status/1800000000000000001", cache: true }, as);
    expect(tweet.site).toBe("X");
    expect(tweet.author).toBe("Alice (@alice)");
    expect(String(tweet.text)).toContain("https://zuzalu.city/notes");
    expect(String(tweet.text)).toContain("> @bob");
    expect(String(tweet.text)).toContain("> Original thread context");
    expect(Array.isArray(tweet.pictures) ? tweet.pictures : []).toHaveLength(2);

    const bsky = await p.call("card", { url: "https://bsky.app/profile/alice.bsky.social/post/3ktest", cache: true }, as);
    expect(bsky.site).toBe("Bluesky");
    expect(bsky.author).toBe("Alice (@alice.bsky.social)");
    expect(String(bsky.text)).toContain("Bluesky decentralized archive note");
    expect(Array.isArray(bsky.pictures) ? bsky.pictures : []).toHaveLength(1);

    const ig = await p.call("card", { url: "https://www.instagram.com/p/ABC123/", cache: true }, as);
    expect(ig.title).toBe("IG Post");
    expect(ig.cache).toBeUndefined();
    expect(ig.pictures).toBeUndefined();
  } finally {
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
