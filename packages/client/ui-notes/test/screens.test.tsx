// @vitest-environment happy-dom
//
// Each screen of this row, drawn under the made-up data in screens/data.ts
// given as sources: 日志 with notes, with none, and with a note the city
// refused; an address nothing answers to; one of V0.2's; and one of V0.2's
// apps that is not here, while it may still come and once it will not. A
// change to how a screen looks shows here, and its kept HTML is changed with
// it, on purpose. (KEEP_SCREENS=1 writes them anew.)

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { AppWait } from "../src/missing.ts";
import type { Notes } from "../src/notes.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { at, drawMissing, drawNotes } = await import("./kit.tsx");

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

const NOTES: Notes = { by: data.ME, ready: true, list: data.NOTES };

const waiting = (over: Partial<AppWait>): AppWait => ({ name: data.APP.name, installed: false, coming: false, waited: false, ...over });
const appAt = at({ path: `/${data.APP.name}`, missing: { kind: "app", ...data.APP } });

async function shot(drawn: { box: HTMLElement; unmount(): void }, then?: (box: HTMLElement) => Promise<void>): Promise<string> {
  if (then) await act(() => then(drawn.box));
  const html = lines(drawn.box.innerHTML);
  drawn.unmount();
  return html;
}

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  notes: () => shot(drawNotes({ notes: NOTES })),
  "notes-empty": () => shot(drawNotes({ notes: { ...NOTES, list: [] } })),
  "notes-refused": () =>
    shot(
      drawNotes({
        notes: NOTES,
        write: async () => {
          throw new Error(data.REFUSED);
        },
      }),
      async (box) => (box.querySelector(".acts button") as HTMLButtonElement).click(),
    ),
  missing: () => shot(drawMissing(at({ path: data.NOWHERE, missing: { kind: "none" } }), waiting({ name: undefined }))),
  gone: () => shot(drawMissing(at({ path: "/invite/abc", missing: { kind: "gone" } }), waiting({ name: undefined }))),
  "app-opening": () => shot(drawMissing(appAt, waiting({ coming: true }))),
  "app-missing": () => shot(drawMissing(appAt, waiting({}))),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`the screen ${name} is as kept`, async () => {
    vi.useFakeTimers({ now: data.NOW, toFake: ["Date"] });
    const file = join(import.meta.dirname, "screens", `${name}.html`);
    const html = await draw();
    if (process.env.KEEP_SCREENS) writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
