import fc from "fast-check";
import { expect, test } from "vitest";
import { buildXSegmentTexts, formatXPosts } from "../src/x-text.ts";

const textArb = fc.string({ unit: fc.constantFrom("a", "b", "好", " ", "\n", "#"), maxLength: 12 });

test("a numbered thread post is its trimmed text and its number, never opening with a blank: an empty one is its number alone (fix 7f49f77ae)", () => {
  fc.assert(
    fc.property(fc.array(textArb, { minLength: 2, maxLength: 8 }), (texts) => {
      const posts = formatXPosts({ texts, numbered: true });
      expect(posts.length).toBe(texts.length);
      posts.forEach((post, i) => {
        const number = `(${i + 1}/${texts.length})`;
        const said = (texts[i] as string).trim();
        expect(post).toBe(said === "" ? number : `${said} ${number}`);
        expect(post).toBe(post.trim());
      });
    }),
    { numRuns: 200 },
  );
});

test("X texts stay aligned with their segments: an empty segment gets no text and no number, the others are numbered among themselves (fix 7f49f77ae)", () => {
  const segmentArb = fc.record({ text: textArb, media: fc.array(fc.constant("cid"), { maxLength: 2 }) });
  fc.assert(
    fc.property(fc.array(segmentArb, { maxLength: 8 }), fc.boolean(), (segments, numbered) => {
      const out = buildXSegmentTexts(segments, numbered);
      expect(out.length).toBe(segments.length);
      const live = segments.flatMap((seg, i) => (seg.text.trim() !== "" || seg.media.length > 0 ? [i] : []));
      segments.forEach((seg, i) => {
        const order = live.indexOf(i);
        if (order < 0) expect(out[i]).toBe("");
        else if (!numbered || live.length < 2) expect(out[i]).toBe(seg.text.trim());
        else expect(out[i]).toBe(`${seg.text.trim()} (${order + 1}/${live.length})`.trim());
      });
    }),
    { numRuns: 200 },
  );
});
