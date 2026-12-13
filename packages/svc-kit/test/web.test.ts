import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  CityServiceHub,
  fetchPublic,
  type PublicLookupFn,
  type PublicRequester,
  readPublicWebPage,
  SvcFailure,
  searchPublicWeb,
} from "../src/index.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-svc-web-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

const failureWord = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => "ok",
    (err: unknown) => (err instanceof SvcFailure ? err.word : String(err)),
  );

describe("fetchPublic & readPublicWebPage SSRF protection and HTML text extraction", () => {
  test("blocks loopback, link-local metadata, RFC1918 private IPs, non-standard ports, and DNS rebinding", async () => {
    const requesterCalls: string[] = [];
    const neverReachPrivate: PublicRequester = async (url, address) => {
      requesterCalls.push(`${url.href}@${address.address}`);
      return {
        status: 200,
        type: "text/html",
        bytes: new TextEncoder().encode("<title>Should not reach</title>"),
      };
    };

    const opts = { maxBytes: 16_384, timeoutMs: 2_000, requester: neverReachPrivate };

    expect(await failureWord(fetchPublic("http://127.0.0.1/admin", opts))).toBe("blocked");
    expect(await failureWord(fetchPublic("http://169.254.169.254/latest/meta-data/", opts))).toBe("blocked");
    expect(await failureWord(fetchPublic("http://10.0.0.1/secret", opts))).toBe("blocked");
    expect(await failureWord(fetchPublic("http://192.168.1.50/", opts))).toBe("blocked");
    expect(await failureWord(fetchPublic("http://[::1]/", opts))).toBe("blocked");
    expect(await failureWord(fetchPublic("http://localhost/internal", opts))).toBe("blocked");
    expect(await failureWord(fetchPublic("http://93.184.216.34:8080/", opts))).toBe("blocked");
    expect(await failureWord(fetchPublic("https://93.184.216.34:8443/", opts))).toBe("blocked");
    expect(await failureWord(fetchPublic("http://93.184.216.34:443/", opts))).toBe("blocked");
    expect(await failureWord(fetchPublic("file:///etc/passwd", opts))).toBe("bad");
    expect(requesterCalls).toEqual([]);

    const mixedRebindLookup: PublicLookupFn = async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "10.0.0.1", family: 4 },
    ];
    expect(
      await failureWord(
        readPublicWebPage("https://dual-record.example/doc", {
          lookup: mixedRebindLookup,
          requester: neverReachPrivate,
        }),
      ),
    ).toBe("blocked");
    expect(requesterCalls).toEqual([]);

    const redirectLookup: PublicLookupFn = async (host) => {
      if (host === "public.example") return [{ address: "93.184.216.34", family: 4 }];
      if (host === "rebind.example") return [{ address: "169.254.169.254", family: 4 }];
      return [{ address: "127.0.0.1", family: 4 }];
    };
    const redirectRequester: PublicRequester = async (url, address) => {
      requesterCalls.push(`${url.hostname}@${address.address}`);
      if (url.hostname === "public.example") {
        return {
          status: 302,
          location: "http://rebind.example/latest/meta-data/",
          type: "text/plain",
          bytes: new Uint8Array(),
        };
      }
      return { status: 200, type: "text/plain", bytes: new TextEncoder().encode("leaked") };
    };

    expect(
      await failureWord(
        readPublicWebPage("https://public.example/go", {
          lookup: redirectLookup,
          requester: redirectRequester,
        }),
      ),
    ).toBe("blocked");
    expect(requesterCalls).toEqual(["public.example@93.184.216.34"]);
  });

  test("observes the caller's URL scope at each hop before resolving the next address", async () => {
    const seen: string[] = [];
    const accepted = "https://slides.example";
    await expect(
      fetchPublic(`${accepted}/download`, {
        maxBytes: 1024,
        timeoutMs: 2000,
        acceptUrl: (url) => url.origin === accepted,
        lookupFn: async (host) => {
          seen.push(host);
          return [{ address: "93.184.216.34", family: 4 }];
        },
        requester: async () => ({ status: 302, type: "", bytes: new Uint8Array(), location: "https://login.example/form" }),
      }),
    ).rejects.toMatchObject({ word: "blocked" });
    expect(seen).toEqual(["slides.example"]);
  });

  test("extracts OG/Twitter metadata and strips script, style, svg, template, comments into clean readable text", async () => {
    const html = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <title>Fallback Title</title>
    <meta property="og:title" content="Zuzalu &amp; Open Governance">
    <meta name="twitter:description" content="Field notes on decentralized city protocols.">
    <meta property="og:site_name" content="Zuzalu Research">
    <style>body { font-family: serif; } .secret-css { content: "CSS_NOISE"; }</style>
    <script>window.__TOKEN__ = "JS_HEAD_SECRET";</script>
  </head>
  <body>
    <!-- HTML_COMMENT_NOISE -->
    <svg><text>SVG_NOISE</text></svg>
    <template><p>TEMPLATE_NOISE</p></template>
    <noscript>NOSCRIPT_NOISE</noscript>
    <h1>Chapter 1: Pop-up Cities</h1>
    <p>First paragraph with <b>bold</b> &amp; &#x201C;quoted&#x201D; text.</p>
    <script>console.log("JS_BODY_SECRET");</script>
    <blockquote>Shared verification scales trust across sovereign communities.</blockquote>
    <ul>
      <li>Signed local-first records</li>
      <li>Composable city services</li>
    </ul>
    <table><tr><td>Year</td><td>2026</td></tr></table>
  </body>
</html>`;

    const publicLookup: PublicLookupFn = async () => [{ address: "93.184.216.34", family: 4 }];
    const page = await readPublicWebPage("https://research.zuzalu.city/governance", {
      lookup: publicLookup,
      requester: async (url) => ({
        status: 200,
        type: "text/html; charset=utf-8",
        bytes: new TextEncoder().encode(url.pathname === "/governance" ? html : ""),
      }),
    });

    expect(page.kind).toBe("page");
    expect(page.url).toBe("https://research.zuzalu.city/governance");
    expect(page.title).toBe("Zuzalu & Open Governance");
    expect(page.desc).toBe("Field notes on decentralized city protocols.");
    expect(page.site).toBe("Zuzalu Research");
    expect(page.text).toContain("Chapter 1: Pop-up Cities");
    expect(page.text).toContain("First paragraph with bold & “quoted” text.");
    expect(page.text).toContain("Shared verification scales trust across sovereign communities.");
    expect(page.text).toContain("Signed local-first records\nComposable city services");
    expect(page.text).toContain("Year 2026");

    for (const forbidden of [
      "CSS_NOISE",
      "JS_HEAD_SECRET",
      "JS_BODY_SECRET",
      "HTML_COMMENT_NOISE",
      "SVG_NOISE",
      "TEMPLATE_NOISE",
      "NOSCRIPT_NOISE",
    ]) {
      expect(page.text).not.toContain(forbidden);
    }

    const clamped = await readPublicWebPage("https://research.zuzalu.city/governance", {
      maxChars: 24,
      lookup: publicLookup,
      requester: async () => ({
        status: 200,
        type: "text/html",
        bytes: new TextEncoder().encode(html),
      }),
    });
    expect(clamped.text).toHaveLength(24);
    expect(clamped.text).toBe("Chapter 1: Pop-up Cities");

    const imageRes = await readPublicWebPage("https://www.zuzalu.city/poster.png", {
      lookup: publicLookup,
      requester: async () => ({
        status: 200,
        type: "image/png",
        bytes: new Uint8Array([1, 2, 3]),
      }),
    });
    expect(imageRes).toEqual({
      url: "https://www.zuzalu.city/poster.png",
      kind: "image",
      title: "",
      site: "zuzalu.city",
      desc: "",
      text: "",
    });
  });
});

describe("searchPublicWeb multi-provider adapters & failover", () => {
  test("throws busy SvcFailure when no web search provider key is configured", async () => {
    const hub = new CityServiceHub({
      root: makeTempDir(),
      city: "did:zu:city1",
      env: { DEEPSEEK_API_KEY: "only-llm-key" },
    });

    await expect(searchPublicWeb(hub, "Zuzalu pop-up city")).rejects.toMatchObject({
      word: "busy",
      message: "no web search provider key is configured for this city",
    });
  });

  test("queries Brave first with X-Subscription-Token, clamps maxResults, and filters non-public hit URLs", async () => {
    let seenUrl = "";
    let seenToken = "";
    const fakeFetch: typeof fetch = async (input, init) => {
      seenUrl = String(input);
      seenToken = new Headers(init?.headers).get("X-Subscription-Token") ?? "";
      return new Response(
        JSON.stringify({
          web: {
            results: [
              {
                title: "<b>Zuzalu</b> Archive",
                url: "https://www.zuzalu.city/archive",
                description: "Primary records &amp; notes.",
              },
              {
                title: "Internal Admin",
                url: "http://127.0.0.1/secret",
                description: "Loopback leak",
              },
              {
                title: "Metadata SSRF",
                url: "http://169.254.169.254/latest",
                description: "Cloud metadata",
              },
              {
                title: "Private LAN",
                url: "http://10.0.0.1/router",
                description: "RFC1918",
              },
              {
                title: "Protocol Specs",
                url: "https://specs.zuzalu.org/zu-v03",
                description: "Signed DAG specifications.",
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const hub = new CityServiceHub({
      root: makeTempDir(),
      city: "did:zu:city1",
      env: {
        BRAVE_API_KEY: "brave-sec-1",
        TAVILY_API_KEY: "tavily-sec-2",
      },
      fetcher: fakeFetch,
    });

    const ans = await searchPublicWeb(hub, "Zuzalu protocol", { maxResults: 20 });
    expect(seenToken).toBe("brave-sec-1");
    expect(seenUrl).toContain("https://api.search.brave.com/res/v1/web/search?");
    expect(seenUrl).toContain("count=8");
    expect(ans.provider).toBe("brave");
    expect(ans.results).toEqual([
      {
        title: "Zuzalu Archive",
        url: "https://www.zuzalu.city/archive",
        site: "zuzalu.city",
        snippet: "Primary records & notes.",
      },
      {
        title: "Protocol Specs",
        url: "https://specs.zuzalu.org/zu-v03",
        site: "specs.zuzalu.org",
        snippet: "Signed DAG specifications.",
      },
    ]);
  });

  test("fails over from Brave upstream error to Tavily, and supports Exa and Bocha adapters", async () => {
    const calledUrls: string[] = [];
    const failoverFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.startsWith("https://api.search.brave.com/")) {
        return new Response(JSON.stringify({ error: "rate limit" }), { status: 429 });
      }
      if (url === "https://api.tavily.com/search") {
        const auth = new Headers(init?.headers).get("authorization");
        expect(auth).toBe("Bearer tvly-key-99");
        const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string; max_results?: number };
        expect(body).toEqual({ query: "Chiang Mai co-living", max_results: 2 });
        return new Response(
          JSON.stringify({
            results: [
              { title: "ZuChiangMai Hub", url: "https://zuchiangmai.com/events", content: "Community gatherings." },
              { title: "Four Seas", url: "https://www.4seas.io/notes", content: "Residency notes." },
              { title: "Extra Hit", url: "https://extra.example/3", content: "Trimmed by maxResults." },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    };

    const hub = new CityServiceHub({
      root: makeTempDir(),
      city: "did:zu:city1",
      env: {
        BRAVE_API_KEY: "brave-dead-key",
        TAVILY_API_KEY: "tvly-key-99",
      },
      fetcher: failoverFetch,
    });

    const tavilyAns = await searchPublicWeb(hub, "  Chiang Mai co-living  ", { maxResults: 2 });
    expect(calledUrls).toHaveLength(2);
    expect(tavilyAns.provider).toBe("tavily");
    expect(tavilyAns.results).toEqual([
      {
        title: "ZuChiangMai Hub",
        url: "https://zuchiangmai.com/events",
        site: "zuchiangmai.com",
        snippet: "Community gatherings.",
      },
      {
        title: "Four Seas",
        url: "https://www.4seas.io/notes",
        site: "4seas.io",
        snippet: "Residency notes.",
      },
    ]);

    const exaBochaHub = new CityServiceHub({
      root: makeTempDir(),
      city: "did:zu:city2",
      env: {
        EXA_API_KEY: "exa-key-1",
        BOCHA_API_KEY: "bocha-key-2",
      },
      fetcher: async (input, init) => {
        const url = String(input);
        if (url === "https://api.exa.ai/search") {
          expect(new Headers(init?.headers).get("x-api-key")).toBe("exa-key-1");
          return new Response("gateway failure", { status: 502 });
        }
        if (url === "https://api.bochaai.com/v1/web-search") {
          expect(new Headers(init?.headers).get("authorization")).toBe("Bearer bocha-key-2");
          return new Response(
            JSON.stringify({
              data: {
                webPages: {
                  value: [{ name: "清迈数字游民指南", url: "https://guide.example.cn/cm", snippet: "共居与开放街区实践" }],
                },
              },
            }),
            { status: 200 },
          );
        }
        return new Response("not found", { status: 404 });
      },
    });

    const bochaAns = await searchPublicWeb(exaBochaHub, "清迈共居", { maxResults: 0 });
    expect(bochaAns).toEqual({
      provider: "bocha",
      results: [
        {
          title: "清迈数字游民指南",
          url: "https://guide.example.cn/cm",
          site: "guide.example.cn",
          snippet: "共居与开放街区实践",
        },
      ],
    });
  });
});
