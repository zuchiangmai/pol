// @vitest-environment happy-dom
//
// 睡眠's page draws each screen as kept in screens/, under the made-up data in
// screens/data.ts: the page given the model's sources as the app's model
// makes them (each night's index and week worked out by score.ts), the
// standard kit's city and names, and driven as a person would. A change to
// how a screen looks shows here, and its kept HTML is changed with it, on
// purpose.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import { hookOf, standardKit } from "@pol/ui/testing";
import { domain } from "@pol/ui/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Job } from "../src/client/importer.ts";
import type { SleepFeed, SleepMine, SleepNight, SleepShare } from "../src/model.ts";
import { dayOf } from "../src/score.ts";
import * as data from "./screens/data.ts";
import { kept } from "./screens/html.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { SleepPage } = await import("../src/client/page.tsx");

const keptAs = (name: string): string => readFileSync(join(import.meta.dirname, "screens", `${name}.html`), "utf8");

beforeEach(() => {
  vi.useFakeTimers({ now: data.NOW, toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

interface Shape {
  readonly loaded?: boolean;
  readonly broken?: boolean;
  readonly nights?: readonly data.Night[];
  readonly feed?: readonly data.Share[];
  readonly job?: Job;
  /** The person lives in the city, visits it, or is in none. */
  readonly city?: "member" | "visitor" | "none";
  readonly sub?: string;
}

/** The person's side as the model hands it over: each night with its index and week. */
function mineOf(shape: Shape): SleepMine {
  const nights = new Map((shape.nights ?? data.NIGHTS).map((n) => [n.day, n as SleepNight]));
  const days = [...nights.keys()].sort();
  return {
    loaded: shape.loaded ?? true,
    broken: shape.broken ?? false,
    meta: nights.size ? data.META : null,
    days,
    nights: new Map(days.map((d) => [d, dayOf(nights.get(d) as SleepNight, nights)])),
  };
}

/** The page over `shape`, as its registration draws it; what the test then does to it. */
async function screen(shape: Shape, then?: (box: HTMLElement) => Promise<void>): Promise<string> {
  const where = shape.city ?? "member";
  const feed: SleepFeed = { city: data.CITY, shares: (shape.feed ?? data.FEED) as readonly SleepShare[] };
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const kit = standardKit({
    useMe: hookOf({ did: data.ME }),
    useCity: hookOf(
      where === "none"
        ? { did: "", name: "", loaded: true, resident: false, roles: [] }
        : { did: data.CITY, name: data.CITY_NAME, loaded: true, resident: where === "member", roles: [] },
    ),
    useApps: hookOf([{ id: "s", name: "sleep", title: "睡眠", publisher: "pol", enabled: true }]),
    useName: ((did: string, pick?: (name: string) => unknown) => {
      const name = data.nameOf(did);
      return pick ? pick(name) : name;
    }) as ReturnType<typeof standardKit>["useName"],
  });
  await act(async () =>
    root.render(
      <SleepPage
        {...kit}
        sub={shape.sub ?? ""}
        useMine={hookOf(cell(mineOf(shape)))}
        useFeed={hookOf(cell(feed))}
        useJob={hookOf(cell<Job | null>(shape.job ?? null))}
        importFile={async () => null}
        wipe={async () => {}}
        share={async () => true}
        say={async () => true}
        off={async () => true}
        t={domain("sleep")}
      />,
    ),
  );
  if (then) await then(box);
  const html = kept(box);
  act(() => root.unmount());
  return html;
}

const click = async (box: HTMLElement, selector: string, text?: string): Promise<void> => {
  const found = [...box.querySelectorAll<HTMLElement>(selector)].find((x) => text === undefined || x.textContent === text);
  if (!found) throw new Error(`nothing to click: ${selector} ${text ?? ""}`);
  await act(async () => found.click());
};

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  loading: () => screen({ loaded: false }),
  empty: () => screen({ nights: [], feed: [] }),
  broken: () => screen({ broken: true, nights: [], feed: [] }),
  full: () => screen({}),
  earlier: () => screen({}, (box) => click(box, ".sl-daynav button")),
  picked: () => screen({}, (box) => click(box, ".sl-bar:not(:disabled)")),
  week: () => screen({}, (box) => click(box, ".sl-seg button", "本周")),
  importing: () => screen({ job: { p: 0.42 } }),
  armed: () => screen({}, (box) => click(box, ".sl-wipe button")),
  dragging: () =>
    screen({}, async (box) => {
      const frame = box.querySelector(".sl-frame") as HTMLElement;
      const over = new Event("dragover", { bubbles: true, cancelable: true });
      Object.defineProperty(over, "dataTransfer", { value: { types: ["Files"], files: [] } });
      await act(async () => void frame.dispatchEvent(over));
    }),
  visitor: () => screen({ city: "visitor" }),
  cityless: () => screen({ city: "none" }),
  city: () => screen({ sub: "city" }),
  detail: () => screen({ sub: `s/${data.BOB_SHARE}` }),
  "detail-week": () => screen({ sub: `s/${data.CAT_SHARE}` }),
  "detail-mine": () => screen({ sub: `s/${data.MY_SHARE}` }),
  "detail-visitor": () => screen({ sub: `s/${data.BOB_SHARE}`, city: "visitor" }),
  gone: () => screen({ sub: "s/did:zu:nobody~2026-11-01" }),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`睡眠's screen ${name} draws as kept`, async () => {
    expect(await draw()).toBe(keptAs(name));
  });
}
