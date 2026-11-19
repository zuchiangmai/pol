// link: reading a card from a page, which addresses may be fetched, and the
// provider's limits and cache with a fake fetcher. The only fetches made are
// to addresses that are refused before any connection.

import { expect, test } from "vitest";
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
} from "../src/plugins/link.ts";
import type { Who } from "../src/plugins/svc-kit.ts";
import { SvcFailure } from "../src/svc.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ANA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BEN = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";

const config = (over: Partial<Config> = {}): Config => {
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
  const gb = new Uint8Array([0xc4, 0xe3, 0xba, 0xc3]); // 你好 in GB18030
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

function provider(fetcher: Fetcher, over: Partial<LinkOptions> = {}, conf: Partial<Config> = {}) {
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
