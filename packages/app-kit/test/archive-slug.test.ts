import { recordSlug } from "@pol/contract/routes";
import { expect, test } from "vitest";
import { archiveSlugTitleOf } from "../src/kinds/public-articles.ts";

test("archiveSlugTitleOf prefers the English manuscript title over a stale edition title", () => {
  expect(
    archiveSlugTitleOf({
      englishManuscriptTitle: "Practical Guide to Gene Therapy From Cellular Fundamentals",
      defaultManuscriptTitle: "Practical Guide to Gene Therapy From Cellular Fundamentals",
      englishEditionTitle: "A Field Guide to Gene Therapy From Cellular Fundamentals",
      defaultEditionTitle: "A Field Guide to Gene Therapy From Cellular Fundamentals",
      itemTitle: "A Field Guide to Gene Therapy From Cellular Fundamentals",
    }),
  ).toBe("Practical Guide to Gene Therapy From Cellular Fundamentals");
  expect(
    recordSlug(
      "block-gene",
      archiveSlugTitleOf({
        englishManuscriptTitle: "Practical Guide to Gene Therapy From Cellular Fundamentals",
        englishEditionTitle: "A Field Guide to Gene Therapy From Cellular Fundamentals",
        itemTitle: "A Field Guide to Gene Therapy From Cellular Fundamentals",
      }),
    ),
  ).toMatch(/^practical-guide-to-gene-therapy-from-/);
});
