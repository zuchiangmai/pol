// @vitest-environment happy-dom
//
// 广场's page draws each screen as kept in screens/, under the made-up data in
// screens/data.ts given as sources, the minute at data.NOW: the same HTML
// V0.2's wall drew before the page was rewritten after DeepSeek Harness, in
// the form screens/html.ts says. A change to how a screen looks shows here,
// and its kept HTML is changed with it, on purpose.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Plaza } from "../src/model.ts";
import * as data from "./screens/data.ts";
import { kept } from "./screens/html.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { PlazaPage } = await import("../src/client/page.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let width: PropertyDescriptor | undefined;
beforeEach(() => {
  width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
});
afterEach(() => {
  if (width) Object.defineProperty(HTMLElement.prototype, "clientWidth", width);
  document.body.replaceChildren();
});

interface Shape {
  /** How wide the page is. */
  readonly width?: number;
  readonly city?: boolean;
  /** Whether the city's chain has been read once. */
  readonly ready?: boolean;
  readonly empty?: boolean;
  /** A curator or a coordinator: they choose what is presented. */
  readonly mine?: boolean;
  /** A coordinator: they also have the city's residents. */
  readonly coordinator?: boolean;
  readonly sub?: string;
}

/** The plaza as the model would hand it over, read at data.NOW. */
function plazaOf({ city = true, empty = false, mine = false }: Shape): Plaza {
  return {
    city: city ? data.CITY : null,
    coming: empty ? [] : data.COMING.filter((e) => e.end >= data.NOW),
    bands: empty ? [] : data.BANDS,
    mine,
  };
}

async function screen(shape: Shape): Promise<string> {
  const w = shape.width ?? data.WIDE;
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => w });
  const roles = shape.coordinator ? ["coordinator"] : shape.mine ? ["curator"] : [];
  const kit = standardKit({
    useCity: hookOf({ did: data.CITY.id, name: data.CITY.name, loaded: shape.ready ?? true, resident: true, roles }),
    useApps: hookOf([{ id: "p", name: "plaza", title: "广场", publisher: "pol", enabled: true }]),
    useFile: (cid: string) => data.fileUrl(cid),
  });
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () =>
    root.render(
      <PlazaPage
        {...kit}
        sub={shape.sub ?? ""}
        usePlaza={hookOf(plazaOf(shape))}
        useNow={hookOf(data.NOW)}
        show={async () => true}
        onEscape={() => () => {}}
        t={domain("plaza")}
      />,
    ),
  );
  await act(async () => {});
  const html = kept(box);
  act(() => root.unmount());
  return html;
}

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  wide: () => screen({}),
  phone: () => screen({ width: data.PHONE }),
  unmeasured: () => screen({ width: 0 }),
  curator: () => screen({ mine: true }),
  coordinator: () => screen({ mine: true, coordinator: true }),
  pick: () => screen({ mine: true, sub: "pick" }),
  "pick-empty": () => screen({ mine: true, sub: "pick", empty: true }),
  empty: () => screen({ empty: true }),
  "no-city": () => screen({ city: false, empty: true }),
  reading: () => screen({ city: false, empty: true, ready: false }),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`广场's screen ${name} is as kept`, async () => {
    const p = join(import.meta.dirname, "screens", `${name}.html`);
    const got = await draw();
    if (process.env.KEEP_SCREENS) writeFileSync(p, got);
    expect(got).toBe(readFileSync(p, "utf8"));
  });
}
