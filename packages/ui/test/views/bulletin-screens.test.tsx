// @vitest-environment happy-dom
//
// 布告栏's screens as V0.2's view draws them, under the made-up data in
// market/bulletin/test/screens/data.ts: the HTML of each is kept in that
// folder (SCREENS=write writes it), so that the view rewritten after DeepSeek
// Harness can be held to the same HTML.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BoardNotice, BulletinBoard } from "@pol/app-kit/views/bulletin";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import * as data from "../../../../market/bulletin/test/screens/data.ts";
import { standInOs } from "../../src/testing.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { BulletinView } = await import("../../src/views/bulletin/view.tsx");

const DIR = join(import.meta.dirname, "../../../../market/bulletin/test/screens");
const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

afterEach(() => document.body.replaceChildren());

interface Shape {
  readonly can?: boolean;
  readonly city?: boolean;
  readonly ready?: boolean;
  readonly empty?: boolean;
}

function board({ can = false, city = true, empty = false }: Shape): BulletinBoard {
  return {
    me: data.ME,
    city: () => (city ? data.CITY : null),
    can: () => can,
    programs: () => (empty ? [] : data.PROGRAMS),
    load: () => {},
    count: () => data.RESIDENTS,
    notices: () => (empty ? [] : (data.NOTICES as readonly BoardNotice[])),
    today: () => ({
      from: data.FROM,
      to: data.TO,
      events: empty ? [] : data.EVENTS,
      joined: empty ? 0 : data.JOINED,
      posted: empty ? 0 : data.NOTICES.filter((n) => n.at >= data.FROM && n.at < data.TO).length,
    }),
    watch: () => () => {},
    post: async () => true,
    takeDown: async () => true,
  };
}

async function screen(shape: Shape, then?: (box: HTMLElement) => void): Promise<string> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const os = standInOs({
    title: () => "布告栏",
    name: (did) => data.NAMES[did] ?? `…${did.slice(-6)}`,
    city: { ready: () => shape.ready ?? true },
  });
  await act(async () => root.render(<BulletinView os={os} api={board(shape)} sub="" renderSlot={() => null} />));
  if (then) await act(async () => then(box));
  const html = lines(box.innerHTML);
  act(() => root.unmount());
  return html;
}

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  visitor: () => screen({}),
  coordinator: () => screen({ can: true }),
  asking: () => screen({ can: true }, (box) => (box.querySelector(".bb-note .bb-off") as HTMLElement).click()),
  empty: () => screen({ empty: true }),
  "no-city": () => screen({ city: false }),
  reading: () => screen({ city: false, ready: false }),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`布告栏's screen ${name}`, async () => {
    const html = await draw();
    const file = join(DIR, `${name}.html`);
    if (process.env.SCREENS === "write") writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
