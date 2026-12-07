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
  readonly sub?: string;
  readonly me?: string;
  readonly can?: boolean;
  readonly city?: boolean;
  readonly ready?: boolean;
  readonly empty?: boolean;
  readonly live?: boolean;
}

const LIVE_DAY = Date.UTC(2026, 10, 18, 9, 0, 0);

function desk({ me = "", can = false, city = true, empty = false, live = false }: Shape): ZutalkDesk {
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
    served: live,
    residents,
    activeCents: empty ? 0 : 1000,
    activeRecipients: empty ? 0 : 1,
    mine: {
      cents: mineGrants.reduce((s, g) => s + g.cents, 0),
      count: mineGrants.length,
      until: mineGrants.reduce((m, g) => Math.max(m, g.until), 0),
    },
    liveQuota: live
      ? {
          isResident: true,
          microsPerSecond: 50,
          asyncMicrosPerSecond: 28,
          leftMicros: 12_550_000,
          totalLimitMicros: 13_600_000,
          monthlyLimitMicros: 3_600_000,
          monthlyUsedMicros: 1_050_000,
          monthlyLeftMicros: 2_550_000,
          monthResetsAt: LIVE_DAY + 13 * 86_400_000,
          grantTotalMicros: 10_000_000,
          grantUsedMicros: 0,
          grantLeftMicros: 10_000_000,
          grants: [],
          sonioxUsed: 6,
          sonioxLimit: 40,
          aiUsed: 14,
          aiLimit: 120,
          sttReady: true,
          aiReady: true,
        }
      : null,
    overview:
      live && can
        ? {
            sttReady: true,
            aiReady: true,
            microsPerSecond: 50,
            asyncMicrosPerSecond: 28,
            residentMonthlyMicros: 3_600_000,
            monthResetsAt: LIVE_DAY + 13 * 86_400_000,
            monthLiveSeconds: 32_820,
            monthLiveMicros: 1_641_000,
            monthAsyncSeconds: 11_000,
            monthAsyncMicros: 308_000,
            monthAiCalls: 30,
            monthActiveUsers: 2,
            openLanes: 3,
            maxOpenLanes: 24,
            recipientUsage: {
              "did:zu:bob": {
                did: "did:zu:bob",
                grantTotalMicros: 10_000_000,
                grantUsedMicros: 0,
                grantLeftMicros: 10_000_000,
                monthResidentUsedMicros: 1_179_800,
                liveSeconds: 18_420,
                liveMicros: 921_000,
                asyncSeconds: 4_600,
                asyncMicros: 128_800,
                aiCalls: 19,
                openLanes: 3,
                lastUsedAt: LIVE_DAY,
              },
              "did:zu:ada": {
                did: "did:zu:ada",
                grantTotalMicros: 0,
                grantUsedMicros: 0,
                grantLeftMicros: 0,
                monthResidentUsedMicros: 899_200,
                liveSeconds: 14_400,
                liveMicros: 720_000,
                asyncSeconds: 6_400,
                asyncMicros: 179_200,
                aiCalls: 11,
                openLanes: 0,
                lastUsedAt: LIVE_DAY - 3_600_000,
              },
            },
          }
        : null,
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
        sub={shape.sub ?? ""}
        useDesk={hookOf(desk(shape))}
        useStore={hookOf(store)}
        actions={store.actions}
        grant={async (to, cents, days) => ({
          ok: true,
          data: { id: "did:zu:ada~g", code: "g", key: "g", to, cents, hours: 10, days, until: LIVE_DAY + days * 86_400_000 },
        })}
        backTo={(fallback) => fallback}
        revoke={async (id) => ({ ok: true, data: { removed: true, id, code: id } })}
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
  resident: () => screen({ me: "did:zu:bob", live: true }),
  client: () => screen({ sub: "client", me: "did:zu:bob" }),
  coordinator: () => screen({ sub: "pulse", me: "did:zu:ada", can: true, live: true }),
  accounts: () => screen({ sub: "accounts", me: "did:zu:ada", can: true, live: true }),
  asking: () =>
    screen({ sub: "accounts", me: "did:zu:ada", can: true, live: true }, (box) => {
      act(() => (box.querySelector('[data-did="did:zu:bob"] .zt-manage-btn') as HTMLElement).click());
      act(() => (box.querySelector(".zt-row .zt-off") as HTMLElement).click());
    }),
  empty: () => screen({ sub: "accounts", me: "did:zu:ada", can: true, empty: true }),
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
