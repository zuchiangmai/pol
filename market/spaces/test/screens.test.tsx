// @vitest-environment happy-dom
//
// HTML snapshot checks for `@pol-market/spaces` screens (`schedule`, `list`,
// `mine`, `review`, `empty`, `opening`).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { SpacesBoard } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { SpacesPage } = await import("../src/client/page.tsx");

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

afterEach(() => document.body.replaceChildren());

interface Shape {
  readonly sub?: string;
  readonly canManage?: boolean;
  readonly loaded?: boolean;
  readonly empty?: boolean;
}

function makeBoard({ canManage = false, loaded = true, empty = false }: Shape): SpacesBoard {
  return {
    loaded,
    city: data.CITY,
    me: "did:zu:bob",
    canManage,
    now: data.NOW,
    zone: 0,
    todayFrom: data.FROM,
    todayTo: data.TO,
    spaces: empty ? [] : data.SPACES,
    holds: empty ? [] : data.HOLDS,
  };
}

async function screen(shape: Shape): Promise<string> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const kit = standardKit({
    useCity: hookOf({ did: data.CITY.id, name: data.CITY.name, loaded: shape.loaded ?? true, resident: true, roles: [] }),
    useApps: hookOf([{ id: "sp", name: "spaces", title: "空间", publisher: "pol", enabled: true }]),
    useName: ((did: string) => data.NAMES[did] ?? `…${did.slice(-6)}`) as ReturnType<typeof standardKit>["useName"],
  });
  await act(async () =>
    root.render(
      <SpacesPage
        {...kit}
        sub={shape.sub ?? ""}
        useBoard={hookOf(makeBoard(shape))}
        saveSpace={async () => "sp-new"}
        removeSpace={async () => {}}
        book={async () => "h-new"}
        cancelHold={async () => {}}
        reviewHold={async () => {}}
        t={domain("spaces")}
      />,
    ),
  );
  const html = lines(box.innerHTML);
  act(() => root.unmount());
  return html;
}

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  schedule: () => screen({ sub: "" }),
  list: () => screen({ sub: "list", canManage: true }),
  mine: () => screen({ sub: "mine" }),
  review: () => screen({ sub: "review", canManage: true }),
  empty: () => screen({ empty: true, canManage: true }),
  opening: () => screen({ loaded: false }),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`空间's screen ${name} matches snapshot`, async () => {
    const p = join(import.meta.dirname, "screens", `${name}.html`);
    const got = await draw();
    if (process.env.KEEP_SCREENS) writeFileSync(p, got);
    expect(got).toBe(readFileSync(p, "utf8"));
  });
}
