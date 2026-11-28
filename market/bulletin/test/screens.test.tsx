// @vitest-environment happy-dom
//
// 布告栏's page draws each screen as kept in screens/, under the made-up data
// in screens/data.ts given as sources: a change to how a screen looks shows
// here, and its kept HTML is changed with it, on purpose.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Board } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { BulletinPage } = await import("../src/client/page.tsx");
const { bulletinStore } = await import("../src/client/store.ts");

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

afterEach(() => document.body.replaceChildren());

interface Shape {
  readonly can?: boolean;
  readonly city?: boolean;
  readonly ready?: boolean;
  readonly empty?: boolean;
}

function board({ can = false, city = true, empty = false }: Shape): Board {
  return {
    city: city ? data.CITY : null,
    can,
    residents: data.RESIDENTS,
    notices: empty ? [] : data.NOTICES,
    programs: empty ? [] : data.PROGRAMS,
    today: {
      from: data.FROM,
      to: data.TO,
      events: empty ? [] : data.EVENTS,
      joined: empty ? 0 : data.JOINED,
      posted: empty ? 0 : data.NOTICES.filter((n) => n.at >= data.FROM && n.at < data.TO).length,
    },
  };
}

async function screen(shape: Shape, then?: (box: HTMLElement) => void): Promise<string> {
  const store = bulletinStore().create();
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const kit = standardKit({
    useCity: hookOf({ did: data.CITY.id, name: data.CITY.name, loaded: shape.ready ?? true, resident: true, roles: [] }),
    useApps: hookOf([{ id: "a", name: "bulletin", title: "布告栏", publisher: "pol", enabled: true }]),
    useName: ((did: string) => data.NAMES[did] ?? `…${did.slice(-6)}`) as ReturnType<typeof standardKit>["useName"],
  });
  await act(async () =>
    root.render(
      <BulletinPage
        {...kit}
        sub=""
        useBoard={hookOf(board(shape))}
        useStore={hookOf(store)}
        actions={store.actions}
        post={async () => true}
        takeDown={async () => true}
        t={domain("bulletin")}
      />,
    ),
  );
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
  test(`布告栏's screen ${name} is as kept`, async () => {
    const p = join(import.meta.dirname, "screens", `${name}.html`);
    const got = await draw();
    if (process.env.KEEP_SCREENS) writeFileSync(p, got);
    expect(got).toBe(readFileSync(p, "utf8"));
  });
}
