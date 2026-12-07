import { unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import fc from "fast-check";
import { expect, test } from "vitest";
import * as echo from "../src/index.ts";
import type { EchoModel } from "../src/model.ts";
import { parseUrlLocally } from "../src/records.ts";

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
const textArb = fc.option(fc.string({ minLength: 1, maxLength: 20 }), { nil: undefined });
const answerArb = fc.record({ key: fc.string({ maxLength: 30 }), author: textArb, title: textArb, text: textArb });

function plant(device: ReturnType<typeof start>): void {
  device.seed(HOST, {
    type: "ev/event",
    key: "talk",
    to: CITY,
    body: { title: "城邦夜谈", start: START, end: START + 3_600_000, place: "大厅", about: "" },
  });
  device.seed(COORD, { type: "ev/review", key: TALK, to: CITY, body: { ok: true } });
  device.seed(RES, { type: "ev/join", key: TALK, to: CITY, at: START - 86_400_000, body: {} });
}

test("a pasted link is kept on the device at once under the key the device works out, before the city's service answers; its answer only fills in what the mention lacks and never moves it to another key (fix bf2741571)", async () => {
  await fc.assert(
    fc.asyncProperty(linkArb, answerArb, async (link, answer) => {
      const parsed = parseUrlLocally(link);
      if (!parsed) throw new Error(`the generator made a link the device cannot read: ${link}`);
      let release: () => void = () => undefined;
      const answered = new Promise<void>((done) => {
        release = done;
      });
      const device = start(echo, {
        me: RES,
        roles: [],
        residents: [COORD, HOST, RES],
        now: NOW,
        services: {
          echo: async (call) => {
            if (call !== "inspect") return {};
            await answered;
            const item: ValueMap = { key: answer.key, url: `${link}#host`, pf: "other" };
            if (answer.author !== undefined) item.author = answer.author;
            if (answer.title !== undefined) item.title = answer.title;
            if (answer.text !== undefined) item.text = answer.text;
            return { item };
          },
        },
      });
      device.office("coordinator", [COORD]);
      plant(device);
      const model = device.model<EchoModel>("echo");
      await device.settle();
      let added = false;
      const adding = unwrapOutcome(model.commands.addLink.run({ target: TALK, url: link })).then(() => {
        added = true;
      });
      await device.settle();
      expect(added).toBe(true);
      const kept = device.records("echo/mention");
      expect(kept.map((r) => r.header.key)).toEqual([parsed.key]);
      expect(kept[0]?.body).toMatchObject({ url: parsed.url, pf: parsed.pf });
      release();
      await adding;
      await device.settle();
      const after = device.records("echo/mention").filter((r) => r.body !== undefined);
      expect(after.map((r) => r.header.key)).toEqual([parsed.key]);
      expect(after[0]?.body).toMatchObject({
        url: parsed.url,
        pf: parsed.pf,
        ...(answer.author ? { author: answer.author } : {}),
        ...(answer.title ? { title: answer.title } : {}),
        ...(answer.text ? { quote: answer.text } : {}),
      });
    }),
    { numRuns: 60 },
  );
});
