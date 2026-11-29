import { APP_ART, isPicture } from "@pol/device";
import { expect, test } from "vitest";
import { ART_NAMES, ART_SPRITE, ART_STYLE, KILN, TILE } from "../src/art.ts";

test("every picture an app can take is in the page's sprite, and the sprite has no other", () => {
  expect(ART_NAMES.map((name) => `p-${name}`).sort()).toEqual([...APP_ART].sort());
  for (const name of APP_ART) {
    expect(isPicture(name)).toBe(true);
    expect(ART_SPRITE).toContain(`<symbol id="${name}" viewBox="0 0 96 96">`);
  }
});

test("each picture's class sets its tile's ground and ink, as V0.2 had them", () => {
  for (const name of ART_NAMES) expect(ART_STYLE).toContain(`.p-${name}{--c:${TILE[name].c};--l:${TILE[name].l}}`);
  expect(TILE.heroes).toEqual({ c: "#2E4A3A", l: "#EFE3C4" });
  expect(ART_STYLE).toContain(`.kiln{--c:${KILN.c};--l:${KILN.l}}`);
});

test("a picture is markup the page wrote: no script, no link out of the page", () => {
  expect(ART_SPRITE).not.toMatch(/<script|href=|url\(|on[a-z]+=/i);
});
