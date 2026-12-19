import { unwrapOutcome } from "@pol/app-kit";
import fc from "fast-check";
import { expect, test } from "vitest";
import { parseExternalUrl } from "../../../packages/svc-echo/src/normalize.ts";
import type { EchoModel } from "../src/model.ts";
import { parseUrlLocally } from "../src/records.ts";
import { startEchoHost } from "./host-harness.ts";

const CITY = "did:zu:city";
const COORD = "did:zu:coord";
const HOST = "did:zu:host";
const RES = "did:zu:resident";
const START = Date.UTC(2026, 10, 17, 19, 0);
const NOW = START + 2 * 86_400_000;
const TALK = `${HOST}~talk`;

const wordArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9]{0,9}$/);
const tailArb = fc.constantFrom("", "?ref_src=share", "?utm_source=x&utm_medium=y", "#top", "/");
const linkArb = fc
  .oneof(
    fc.tuple(wordArb, fc.bigInt({ min: 10_000_000n, max: 10n ** 20n })).map(([who, id]) => `https://x.com/${who}/status/${id}`),
    fc.tuple(wordArb, fc.stringMatching(/^[a-z0-9]{3,12}$/)).map(([who, id]) => `https://bsky.app/profile/${who}.bsky.social/post/${id}`),
    fc.tuple(wordArb, fc.stringMatching(/^[0-9a-f]{6,16}$/)).map(([who, hash]) => `https://warpcast.com/${who}/0x${hash}`),
    fc.tuple(wordArb, wordArb).map(([site, page]) => `https://${site.toLowerCase()}.example/${page}`),
  )
  .chain((link) => tailArb.map((tail) => `${link}${tail}`));
const textArb = fc.option(
  fc.stringMatching(/^[A-Za-z0-9 ]{1,20}$/).filter((s) => s.trim().length > 0),
  { nil: undefined },
);
const answerArb = fc.record({ key: fc.string({ maxLength: 30 }), title: textArb });

test("pasted links persist in Host SQLite strictly under the canonical parsed key and never sign client echo/mention records", async () => {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  let currentTitle: string | undefined;
  const device = startEchoHost({
    me: HOST,
    roles: [],
    residents: [COORD, HOST, RES],
    now: NOW,
    fetcher: async (input) => {
      const u = String(input);
      if (u.includes("getPostThread")) {
        return new Response(
          JSON.stringify({
            thread: {
              post: {
                uri: "at://did:plc:x/app.bsky.feed.post/altkey",
                author: { handle: "alt.bsky.social", displayName: "Alt" },
                record: { text: currentTitle ?? "Note" },
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(`<html><head><title>${esc(currentTitle ?? "")}</title></head><body></body></html>`, { status: 200 });
    },
  });
  try {
    device.office("coordinator", [COORD]);
    device.seed(HOST, {
      type: "ev/event",
      key: "talk",
      to: CITY,
      body: { title: "城邦夜谈", start: START, end: START + 3_600_000, place: "大厅", about: "" },
    });
    device.seed(COORD, { type: "ev/review", key: TALK, to: CITY, body: { ok: true } });
    await device.syncHost();
    const model = device.model<EchoModel>("echo");

    await fc.assert(
      fc.asyncProperty(linkArb, answerArb, async (link, answer) => {
        const parsed = parseUrlLocally(link);
        if (!parsed) throw new Error(`the generator made a link the device cannot read: ${link}`);
        const hostParsed = parseExternalUrl(parsed.url);
        if (!hostParsed) throw new Error(`host could not parse link: ${parsed.url}`);
        device.tick(5_000);
        currentTitle = answer.title?.trim() || undefined;
        await unwrapOutcome(model.commands.addLink.run({ target: TALK, url: link }));
        expect(device.records("echo/mention")).toHaveLength(0);
        const stored = device.host.stateStore.getMention(TALK, hostParsed.key);
        expect(stored).toMatchObject({
          target: TALK,
          key: hostParsed.key,
          url: hostParsed.url,
          pf: hostParsed.pf,
          via: "hand",
        });
        if (answer.key && answer.key !== hostParsed.key) {
          expect(device.host.stateStore.getMention(TALK, answer.key)).toBeUndefined();
        }
      }),
      { numRuns: 30 },
    );
  } finally {
    device.dispose();
  }
});
