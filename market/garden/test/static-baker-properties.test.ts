import fc from "fast-check";
import { expect, test } from "vitest";
import { bakeStaticSite, defaultStudioDraft } from "../src/static-baker.ts";

const folderArb = fc.string({ unit: fc.constantFrom("a", "b", "c", "0", "-", "_"), minLength: 1, maxLength: 6 });

const pictureArb = fc.record({
  folders: fc.array(folderArb, { maxLength: 3 }),
  lead: fc.constantFrom("", "./", "/", "././"),
  tail: fc.constantFrom("", "?v=2", "#top"),
  kept: fc.boolean(),
});

const farArb = fc.constantFrom(
  "https://example.com/far.jpg",
  "//cdn.example.com/far.jpg",
  "data:image/gif;base64,AAAA",
  "../up/far.jpg",
  "a//far.jpg",
);

test("the studio preview shows an imported page's picture from whatever folder it sits in and however its path is written, touches no address off the site, and publishing keeps every path as written (fix b5d347be2)", () => {
  fc.assert(
    fc.property(fc.array(pictureArb, { minLength: 1, maxLength: 6 }), farArb, (pictures, far) => {
      const written = pictures.map((p, i) => `${p.lead}${[...p.folders, `pic${i}.png`].join("/")}${p.tail}`);
      const dataOf = (i: number): string => `data:image/png;base64,PIC${i}END`;
      const mediaUrls = Object.fromEntries(
        pictures.flatMap((p, i) => (p.kept ? [[`/${[...p.folders, `pic${i}.png`].join("/")}`, dataOf(i)] as const] : [])),
      );
      const studio = {
        ...defaultStudioDraft({ name: "Dr. Kim Lye", bio: "", now: Date.UTC(2026, 11, 5) }),
        externalHtml: [
          "<!doctype html><html><head></head><body>",
          ...written.map((src) => `<img src="${src}" alt="">`),
          `<img src="${far}" alt="">`,
          "<h1>Dr. Kim Lye</h1></body></html>",
        ].join(""),
      };

      const preview = bakeStaticSite(studio, [], [], { preview: true, mediaUrls }).homeHtml;
      pictures.forEach((p, i) => {
        expect(preview.includes(`src="${dataOf(i)}"`)).toBe(p.kept);
        expect(preview.includes(`src="${written[i]}"`)).toBe(!p.kept);
      });
      expect(preview).toContain(`src="${far}"`);

      const published = bakeStaticSite(studio, [], [], { preview: false }).homeHtml;
      for (const src of [...written, far]) expect(published).toContain(`src="${src}"`);
      expect(published).not.toContain("base64,PIC");
    }),
    { numRuns: 100 },
  );
});
