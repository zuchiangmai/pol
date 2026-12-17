// @vitest-environment happy-dom

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DEFAULT_CONFIG, type Plaza } from "../src/model.ts";
import * as data from "./screens/data.ts";
import { kept } from "./screens/html.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { PlazaPage } = await import("../src/client/page.tsx");
const { plazaStore } = await import("../src/client/store.ts");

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
  readonly width?: number;
  readonly city?: boolean;
  readonly ready?: boolean;
  readonly empty?: boolean;
  readonly mine?: boolean;
  readonly coordinator?: boolean;
  readonly sub?: string;
}

function plazaOf({ city = true, empty = false, mine = false }: Shape): Plaza {
  return {
    city: city ? data.CITY : null,
    config: DEFAULT_CONFIG,
    coming: empty ? [] : data.COMING.filter((e) => e.end >= data.NOW),
    events: empty ? [] : data.EVENTS,
    works: empty
      ? []
      : data.EVENTS.flatMap((e) =>
          e.photos.map((photo) => ({
            id: photo.id,
            blockId: photo.id,
            kind: "photo" as const,
            eventId: e.id,
            at: e.start,
            title: e.title,
            cover: photo,
          })),
        ),
    residents: empty ? [] : data.RESIDENTS,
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
  const store = plazaStore().create();
  await act(async () =>
    root.render(
      <PlazaPage
        {...kit}
        renderSlot={() => null}
        sub={shape.sub ?? ""}
        usePlaza={hookOf(plazaOf(shape))}
        useNow={hookOf(data.NOW)}
        useStore={hookOf(store)}
        actions={store.actions}
        show={async (id, on, hideSeries) => ({ ok: true, data: { id, code: id, on, hideSeries: hideSeries === true } })}
        star={async (id, on) => ({ ok: true, data: { id, starred: on } })}
        pin={async (id, on) => ({ ok: true, data: { id, code: id, pinned: on } })}
        movePin={async (id, dir) => ({ ok: true, data: { id, code: id, direction: dir < 0 ? "up" : "down" } })}
        configure={async (patch) => ({ ok: true, data: { config: { ...DEFAULT_CONFIG, ...patch } } })}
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
  showcase: () => screen({ sub: "showcase" }),
  wide: () => screen({}),
  phone: () => screen({ width: data.PHONE }),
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
