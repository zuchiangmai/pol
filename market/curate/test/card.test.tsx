// @vitest-environment happy-dom

import { cell, refusal } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages, domain } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hookOf, standardKit } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import {
  CurateGapsCard,
  CurateGapsQuick,
  CurateInboxCard,
  CurateInboxQuick,
  curatePendingCount,
  heatLevelOf,
  inboxQueuesOf,
  venueGapMatrix,
  ZERO_SIBLINGS,
} from "../src/client/card.tsx";
import * as client from "../src/client/index.ts";
import { curateCommands } from "../src/commands.ts";
import type { CurateEvent, CurateFormsSnap, CurateModel, CurateSnap } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DAY = Date.UTC(2026, 11, 7);

function makeEvent(id: string, title: string, place: string, dayOffset: number, review: CurateEvent["review"] = "ok"): CurateEvent {
  return {
    ...data.READING,
    id,
    title,
    place,
    start: DAY + dayOffset * 86_400_000 + 14 * 3_600_000,
    end: DAY + dayOffset * 86_400_000 + 16 * 3_600_000,
    tz: "UTC",
    review,
    trash: null,
    scope: "public",
    state: "",
  };
}

const EMPTY_FORMS: CurateFormsSnap = {
  loaded: true,
  online: true,
  defs: new Map(),
  feedback: [],
  applications: [],
  vetting: [],
};

let reactRoot: Root | undefined;
let cordisRoot: Context | undefined;

afterEach(async () => {
  if (reactRoot) act(() => reactRoot?.unmount());
  reactRoot = undefined;
  if (cordisRoot) await cordisRoot.fiber.dispose();
  cordisRoot = undefined;
  document.body.replaceChildren();
});

test("derives inbox queues hiding zero-count sibling queues and renders All caught up when total is 0", async () => {
  await applyLanguages(["en"]);
  const t = domain("curate");
  const waitingEv = makeEvent("did:zu:ada~w1", "Solar Punk Workshop", "Commons 2F", 1, "wait");
  const snap: CurateSnap = {
    loaded: true,
    me: data.ME,
    city: { ...data.CITY_OF, places: ["Commons 2F", "Library 3F", "Longevity 1F"] },
    office: "coordinator",
    world: new Map([[waitingEv.id, waitingEv]]),
    log: [],
    online: true,
  };

  expect(curatePendingCount(snap, EMPTY_FORMS)).toBe(1);
  const derived = inboxQueuesOf(1, { spaces: 2, archive: 0, embassy: 1, echo: 0 }, t);
  expect(derived.total).toBe(4);
  expect(derived.segments).toHaveLength(5);
  expect(derived.active.map((r) => [r.id, r.count])).toEqual([
    ["spaces", 2],
    ["curate", 1],
    ["embassy", 1],
  ]);

  const box = document.createElement("div");
  document.body.append(box);
  reactRoot = createRoot(box);
  act(() =>
    reactRoot?.render(
      <CurateInboxCard
        {...standardKit()}
        size="large"
        mark={{ icon: "p-pinakotheke", ground: "p-pinakotheke" }}
        name="Action Inbox"
        useCurate={hookOf(snap)}
        useForms={hookOf(EMPTY_FORMS)}
        useSiblings={hookOf({ spaces: 2, archive: 0, embassy: 1, echo: 0 })}
        useClock={hookOf(DAY)}
        t={t}
      />,
    ),
  );
  expect(box.querySelector(".cu-w-total")?.textContent).toBe("4");
  expect(box.querySelectorAll(".cu-w-seg")).toHaveLength(5);
  expect(box.querySelectorAll(".cu-w-row")).toHaveLength(3);

  const calmSnap: CurateSnap = { ...snap, world: new Map() };
  act(() =>
    reactRoot?.render(
      <CurateInboxCard
        {...standardKit()}
        size="large"
        mark={{ icon: "p-pinakotheke", ground: "p-pinakotheke" }}
        name="Action Inbox"
        useCurate={hookOf(calmSnap)}
        useForms={hookOf(EMPTY_FORMS)}
        useSiblings={hookOf(ZERO_SIBLINGS)}
        useClock={hookOf(DAY)}
        t={t}
      />,
    ),
  );
  expect(box.querySelector(".cu-w-total")?.textContent).toBe("0");
  expect(box.querySelector(".cu-w-calm")?.textContent).toBe("All caught up");

  const visited: string[] = [];
  act(() =>
    reactRoot?.render(
      <CurateInboxQuick
        {...standardKit()}
        mark={{ icon: "p-pinakotheke", ground: "p-pinakotheke" }}
        name="Action Inbox"
        close={() => {}}
        go={(href) => visited.push(href)}
        useCurate={hookOf(snap)}
        useForms={hookOf(EMPTY_FORMS)}
        useSiblings={hookOf({ spaces: 2, archive: 0, embassy: 0, echo: 0 })}
        useClock={hookOf(DAY)}
        t={t}
      />,
    ),
  );
  const buttons = [...box.querySelectorAll("button")];
  const openSpacesQueue = buttons.find((b) => b.textContent === "Open");
  const reviewProposal = buttons.find((b) => b.textContent === "Review");
  act(() => openSpacesQueue?.click());
  act(() => reviewProposal?.click());
  expect(visited[0]).toBe("/spaces/review");
  expect(visited[1]).toMatch(/^\/curate\/inbox\//);
});

test("computes 7-day × top venues heatmap matrix and lists empty venue days in CurateGapsQuick", async () => {
  await applyLanguages(["en"]);
  const t = domain("curate");
  const events: readonly CurateEvent[] = [
    makeEvent("e1", "Talk 1", "Longevity 1F", 0),
    makeEvent("e2", "Talk 2", "Longevity 1F", 0),
    makeEvent("e3", "Talk 3", "Longevity 1F", 0),
    makeEvent("e4", "Talk 4", "Longevity 1F", 0),
    makeEvent("e5", "Study", "Library 3F", 1),
  ];
  const snap: CurateSnap = {
    loaded: true,
    me: data.ME,
    city: { ...data.CITY_OF, places: ["Longevity 1F", "Library 3F", "Commons 2F"] },
    office: "coordinator",
    world: new Map(events.map((e) => [e.id, e])),
    log: [],
    online: true,
  };

  const matrix = venueGapMatrix(snap, DAY, 3);
  expect(matrix.days).toHaveLength(7);
  expect(matrix.venues.map((v) => v.code)).toEqual(["LNG", "LIB", "CMN"]);
  expect(matrix.venues[0]?.counts[0]).toBe(4);
  expect(matrix.venues[2]?.emptyDays).toHaveLength(7);
  expect(heatLevelOf(0)).toBe("0");
  expect(heatLevelOf(1)).toBe("1");
  expect(heatLevelOf(3)).toBe("2");
  expect(heatLevelOf(4)).toBe("3");

  const box = document.createElement("div");
  document.body.append(box);
  reactRoot = createRoot(box);
  act(() =>
    reactRoot?.render(
      <CurateGapsCard
        {...standardKit()}
        size="medium"
        mark={{ icon: "p-pinakotheke", ground: "p-pinakotheke" }}
        name="Schedule Gaps"
        useCurate={hookOf(snap)}
        useClock={hookOf(DAY)}
        t={t}
      />,
    ),
  );
  expect(box.querySelectorAll(".cu-w-cell")).toHaveLength(21);
  expect(box.querySelectorAll('.cu-w-cell[data-level="0"]').length).toBe(19);
  expect(box.querySelectorAll('.cu-w-cell[data-level="3"]').length).toBe(1);

  const visited: string[] = [];
  act(() =>
    reactRoot?.render(
      <CurateGapsQuick
        {...standardKit()}
        mark={{ icon: "p-pinakotheke", ground: "p-pinakotheke" }}
        name="Schedule Gaps"
        close={() => {}}
        go={(href) => visited.push(href)}
        useCurate={hookOf(snap)}
        useClock={hookOf(DAY)}
        t={t}
      />,
    ),
  );
  expect(box.querySelectorAll(".cu-q-gap-chip").length).toBe(19);
  const placesBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === "Places");
  act(() => placesBtn?.click());
  expect(visited).toEqual(["/curate/places"]);
});

test("registers curate/inbox and curate/gaps on admin page and reacts to sibling model.spaces tile signals", async () => {
  await applyLanguages(["en"]);
  cordisRoot = new Context();
  await cordisRoot.use(ViewService);
  await cordisRoot.use(renderer);
  await cordisRoot.use(locale);
  await framed(cordisRoot);
  await cordisRoot.use(client);

  const snap: CurateSnap = {
    loaded: true,
    me: data.ME,
    city: data.CITY_OF,
    office: "coordinator",
    world: new Map(),
    log: [],
    online: true,
  };
  const no = async (): Promise<never> => {
    throw refusal("Only coordinators and curators can open this.");
  };
  const model: CurateModel = {
    sources: { curate: cell(snap), forms: cell(EMPTY_FORMS) },
    commands: curateCommands({
      readSnap: async () => snap,
      readForms: async () => EMPTY_FORMS,
      pass: no,
      decline: no,
      bin: no,
      setHosts: no,
      addPlace: no,
      removePlace: no,
      setAllowVisitors: no,
      reviewEvent: no,
      reviewApplication: no,
      setFormOpen: no,
    }),
    tile: cell({}),
  };

  const spacesTile = cell({ waiting: 3 });
  cordisRoot.provide("model.spaces", { sources: {}, tile: spacesTile } as never);

  cordisRoot.slots.register(
    {
      name: "main",
      key: "Desk",
      children: {
        "desk.widget": { kind: "list", scope: "root" },
        "desk.quick": { kind: "list", scope: "root" },
      },
      inject: () => ({}),
    },
    ({ renderSlot }) => {
      void renderSlot;
      return null;
    },
  );

  const app = cordisRoot.use(guarded({ apply: (c: Context) => void c.provide("model.curate", model) }, "curate"));
  await app;

  await vi.waitFor(() => {
    expect(cordisRoot?.slots.entriesOfSlot("desk.widget").map((e) => e.options.id)).toEqual(["curate/inbox", "curate/gaps"]);
  });
  expect(cordisRoot.slots.entriesOfSlot("desk.quick").map((e) => e.options.id)).toEqual(["curate/inbox", "curate/gaps"]);

  const inboxEntry = cordisRoot.slots.entriesOfSlot("desk.widget").find((e) => e.options.id === "curate/inbox");
  const inboxInjected = inboxEntry?.inject?.() as {
    hooks: { siblings: { getSnapshot(): { spaces: number } } };
    widget: { page?: string; for?: readonly string[] };
  };
  expect(inboxInjected.widget.page).toBe("admin");
  expect(inboxInjected.widget.for).toEqual(["coordinator", "curator"]);
  expect(inboxInjected.hooks.siblings.getSnapshot().spaces).toBe(3);

  spacesTile.set({ waiting: 5 });
  expect(inboxInjected.hooks.siblings.getSnapshot().spaces).toBe(5);

  await app.dispose();
  await vi.waitFor(() => expect(cordisRoot?.slots.entriesOfSlot("desk.widget")).toEqual([]));
  expect(cordisRoot.slots.entriesOfSlot("desk.quick")).toEqual([]);
});
