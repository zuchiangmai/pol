// @vitest-environment happy-dom

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { ZutalkDesk } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { ZutalkPage } = await import("../src/client/page.tsx");
const { zutalkStore } = await import("../src/client/store.ts");

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

afterEach(() => document.body.replaceChildren());

interface Shape {
  readonly me?: string;
  readonly can?: boolean;
  readonly city?: boolean;
  readonly ready?: boolean;
  readonly empty?: boolean;
}

function desk({ me = "", can = false, city = true, empty = false }: Shape): ZutalkDesk {
  const residents = empty ? [] : data.RESIDENTS;
  const residentSet = new Set(residents);
  const grants = empty
    ? []
    : data.GRANTS.map((g) => ({
        ...g,
        toResident: residentSet.has(g.to),
        mineToRevoke: can && g.by === me,
      }));
  const mineGrants = grants.filter((g) => me !== "" && g.to === me && g.active);
  return {
    city: city ? data.CITY : null,
    me,
    resident: me !== "" && residentSet.has(me),
    can,
    served: false,
    residents,
    activeCents: empty ? 0 : 1000,
    activeRecipients: empty ? 0 : 1,
    mine: {
      cents: mineGrants.reduce((s, g) => s + g.cents, 0),
      count: mineGrants.length,
      until: mineGrants.reduce((m, g) => Math.max(g.until, m), 0),
    },
    liveQuota: null,
    overview: null,
    grants,
    events: new Map(),
  };
}

async function screen(shape: Shape, then?: (box: HTMLElement) => void): Promise<string> {
  const store = zutalkStore().create();
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const kit = standardKit({
    useCity: hookOf({
      did: data.CITY.id,
      name: data.CITY.name,
      loaded: shape.ready ?? true,
      resident: shape.me !== "" && !shape.empty,
      roles: shape.can ? ["coordinator"] : [],
    }),
    useApps: hookOf([{ id: "a", name: "zutalk", title: "ZuTalk", publisher: "pol", enabled: true }]),
    useName: ((did: string) => data.NAMES[did] ?? `…${did.slice(-6)}`) as ReturnType<typeof standardKit>["useName"],
  });
  await act(async () =>
    root.render(
      <ZutalkPage
        {...kit}
        sub=""
        useDesk={hookOf(desk(shape))}
        useStore={hookOf(store)}
        actions={store.actions}
        grant={async () => true}
        backTo={(fallback) => fallback}
        revoke={async () => true}
        t={domain("zutalk")}
      />,
    ),
  );
  if (then) then(box);
  const html = lines(box.innerHTML);
  act(() => root.unmount());
  return html;
}

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  visitor: () => screen({}),
  resident: () => screen({ me: "did:zu:bob" }),
  coordinator: () => screen({ me: "did:zu:ada", can: true }),
  asking: () =>
    screen({ me: "did:zu:ada", can: true }, (box) => {
      act(() => (box.querySelector('[data-did="did:zu:bob"] .zt-manage-btn') as HTMLElement).click());
      act(() => (box.querySelector(".zt-row .zt-off") as HTMLElement).click());
    }),
  empty: () => screen({ me: "did:zu:ada", can: true, empty: true }),
  "no-city": () => screen({ city: false }),
  reading: () => screen({ city: false, ready: false }),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`ZuTalk screen ${name} matches snapshot`, async () => {
    const p = join(import.meta.dirname, "screens", `${name}.html`);
    const got = await draw();
    if (process.env.KEEP_SCREENS) writeFileSync(p, got);
    expect(got).toBe(readFileSync(p, "utf8"));
  });
}
