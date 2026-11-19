// @vitest-environment happy-dom
//
// One person, one mark: the sigil V0.2's views draw (v02/lib/sigil.js) is the
// one the shell and apps draw with the kernel's <sigil>
// (packages/device/src/view.ts), for pol's identity numbers, which are DIDs.
// The desk's avatar and 设置's name card are then the same picture.

import { renderView, v } from "@pol/device";
import { expect, test } from "vitest";
import { cityMark, sigil } from "../src/v02/lib/sigil.js";

const kernel = (value: string, size: number): string => (renderView(v("sigil", { value, size }), document) as Element).outerHTML;
const views = (html: string): string => {
  const box = document.createElement("div");
  box.innerHTML = html;
  return (box.firstElementChild as Element).outerHTML;
};

test("for a DID, V0.2's sigil and the kernel's draw the same picture", () => {
  for (const did of ["did:zu:p5zgkpnoari25tsncyar75vb", "did:zu:abc", "did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK"]) {
    for (const size of [22, 44, 64]) expect(views(sigil(did, size))).toBe(kernel(did, size));
  }
});

test("different people get different marks, and a city without a logo gets its own", () => {
  expect(sigil("did:zu:aaaa", 36)).not.toBe(sigil("did:zu:aaab", 36));
  expect(views(cityMark({ id: "did:zu:city" }, 36))).toBe(kernel("did:zu:city", 36));
});
