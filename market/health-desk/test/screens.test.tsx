// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { DeskFace, Gate } from "../src/client/face.ts";
import type { BikeLine, RoomStay } from "../src/client/lib/desk.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { DeskPage } = await import("../src/client/page.tsx");

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;
const nothing = async () => ({ ok: false as const, code: "network" as const });

afterEach(() => document.body.replaceChildren());

async function screen(gate: Gate): Promise<string> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const kit = standardKit({
    useApps: hookOf([{ id: "a", name: "health-desk", title: "健康服务台", publisher: "pol", enabled: true }]),
  });
  const face: Omit<DeskFace, "hooks"> = {
    recheck: () => {},
    revoke: () => {},
    refresh: () => {},
    who: nothing,
    start: nothing,
    stop: nothing,
    release: nothing,
    roomsNow: nothing,
    roomMove: nothing,
    bikeEnd: nothing,
    bikeClear: nothing,
    submit: nothing,
    claim: nothing,
    staff: nothing,
    staffAdd: nothing,
    staffRemove: nothing,
    seal: async () => ({ ok: false, code: "empty" }),
    setNote: async () => {},
    addRecent: async () => {},
    dropRecent: async () => {},
    lens: () => () => {},
    print: () => {},
    deviceCode: async () => undefined,
    now: () => data.NOW,
  };
  await act(async () =>
    root.render(
      <DeskPage
        {...kit}
        {...face}
        sub=""
        useGate={hookOf(gate)}
        useBoard={hookOf({ board: data.BOARD, at: data.NOW, err: null })}
        useRooms={hookOf<readonly RoomStay[] | null>(null)}
        useBikes={hookOf<readonly BikeLine[] | null>(null)}
        useNotes={hookOf(data.NOTES)}
        useRecent={hookOf(data.RECENT)}
        useAccount={hookOf<string | null>(data.ME)}
        usePass={hookOf({ text: "x", figure: data.PASS })}
        t={domain("health-desk")}
      />,
    ),
  );
  const html = lines(box.innerHTML);
  act(() => root.unmount());
  return html;
}

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  loading: () => screen({ k: "loading" }),
  noaccess: () => screen({ k: "noaccess" }),
  error: () => screen({ k: "error", code: "network" }),
  board: () => screen({ k: "ready", admins: [] }),
  "board-admin": () => screen({ k: "ready", admins: [data.ME] }),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`健康服务台's screen ${name} is as kept`, async () => {
    const file = join(import.meta.dirname, "screens", `${name}.html`);
    const html = await draw();
    if (process.env.KEEP_SCREENS) (await import("node:fs")).writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
