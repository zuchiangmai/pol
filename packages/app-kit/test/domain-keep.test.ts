import * as bulletinApp from "@pol-market/bulletin";
import * as echoApp from "@pol-market/echo";
import * as eventsApp from "@pol-market/events";
import * as poapApp from "@pol-market/poap";
import * as podcastApp from "@pol-market/podcast";
import * as postApp from "@pol-market/post";
import * as spacesApp from "@pol-market/spaces";
import * as zutalkApp from "@pol-market/zutalk";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import * as appKit from "../src/index.ts";
import { batch, cell, keepFields } from "../src/index.ts";
import { start } from "../src/testing.ts";

describe("deriveKept structural reconciliation", () => {
  test("property: preserves unchanged top-level field references and suppresses redundant notifications across arbitrary updates", () => {
    const deriveKept = (appKit as Record<string, unknown>).deriveKept as
      | (<A, B, R extends object>(
          initial: R,
          sources: readonly [appKit.Source<A>, appKit.Source<B>],
          compute: (prev: R, a: A, b: B) => R,
        ) => appKit.Source<R>)
      | undefined;
    expect(typeof deriveKept).toBe("function");
    if (!deriveKept) return;

    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            left: fc.array(fc.string({ maxLength: 8 }), { maxLength: 4 }),
            right: fc.integer({ min: 0, max: 5 }),
          }),
          { minLength: 1, maxLength: 25 },
        ),
        (steps) => {
          const leftCell = cell<readonly string[]>([]);
          const rightCell = cell<number>(0);
          const initial = { left: [] as readonly string[], meta: { right: 0 } };
          const derived = deriveKept(initial, [leftCell, rightCell], (_prev, left, right) => ({
            left: [...left],
            meta: { right },
          }));

          let wakes = 0;
          let prevSnap = derived.getSnapshot();
          const stop = derived.subscribe(() => {
            wakes += 1;
          });

          for (const step of steps) {
            const beforeWakes = wakes;
            const expected = keepFields(prevSnap, { left: [...step.left], meta: { right: step.right } });
            batch(() => {
              leftCell.set([...step.left]);
              rightCell.set(step.right);
            });
            const nowSnap = derived.getSnapshot();
            if (expected === prevSnap) {
              expect(nowSnap).toBe(prevSnap);
              expect(wakes).toBe(beforeWakes);
            } else {
              expect(wakes).toBe(beforeWakes + 1);
              if (expected.left === prevSnap.left) expect(nowSnap.left).toBe(prevSnap.left);
              if (expected.meta === prevSnap.meta) expect(nowSnap.meta).toBe(prevSnap.meta);
            }
            prevSnap = nowSnap;
          }
          stop();
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe("domain.events shared read-only projection source", () => {
  test("events provides domain.events.calendar and downstream poap/bulletin reuse it without duplicate ev/* folds while keeping standalone offline fallback", async () => {
    const standalonePoap = start(poapApp, { me: "did:zu:ada", city: "did:zu:city", offline: true, hangHost: true });
    standalonePoap.seed("did:zu:ada", {
      type: "ev/event",
      key: "ev1",
      to: "did:zu:city",
      body: { title: "独立离线茶会", start: 1_700_000_000_000, end: 1_700_003_600_000, place: "院子", about: "" },
    });
    await standalonePoap.settle();
    const poapModelAlone = standalonePoap.model<{ sources: { poap: { getSnapshot(): { loaded: boolean; events: { title: string }[] } } } }>(
      "poap",
    );
    expect(poapModelAlone.sources.poap.getSnapshot().loaded).toBe(true);
    expect(poapModelAlone.sources.poap.getSnapshot().events.map((e) => e.title)).toEqual(["独立离线茶会"]);
    standalonePoap.dispose();

    const shared = start(eventsApp, { me: "did:zu:ada", city: "did:zu:city", roles: ["coordinator"], offline: true, hangHost: true });
    shared.seed("did:zu:ada", {
      type: "ev/event",
      key: "ev2",
      to: "did:zu:city",
      body: {
        title: "共享日历晨会",
        start: shared.ctx.clock.now() + 60_000,
        end: shared.ctx.clock.now() + 3_600_000,
        place: "大厅",
        about: "",
      },
    });
    await shared.settle();
    const domainEvents = (shared.ctx as unknown as Record<string, unknown>)["domain.events"] as
      | { calendar?: appKit.Source<unknown> }
      | undefined;
    expect(domainEvents?.calendar).toBeDefined();

    const queriesBefore = shared.queries.filter((q) => q.type?.startsWith("ev/")).length;
    poapApp.apply(shared.ctx as never);
    bulletinApp.apply(shared.ctx as never);
    await shared.settle();

    const poapSnap = shared
      .model<{ sources: { poap: { getSnapshot(): { loaded: boolean; events: { title: string }[] } } } }>("poap")
      .sources.poap.getSnapshot();
    const boardSnap = shared
      .model<{ sources: { board: { getSnapshot(): { loaded: boolean; today: { events: { title: string }[] } } } } }>("bulletin")
      .sources.board.getSnapshot();

    expect(poapSnap.loaded).toBe(true);
    expect(poapSnap.events.map((e) => e.title)).toEqual(["共享日历晨会"]);
    expect(boardSnap.loaded).toBe(true);
    expect(boardSnap.today.events.map((e) => e.title)).toEqual(["共享日历晨会"]);

    const queriesAfter = shared.queries.filter((q) => q.type?.startsWith("ev/")).length;
    expect(queriesAfter).toBe(queriesBefore);
    shared.dispose();
  });

  test("zutalk, post, podcast, and spaces reuse domain.events.calendar with zero duplicate ev/* queries while keeping standalone offline fallback, and echo drops its duplicate echo.events unit", async () => {
    const city = "did:zu:city";
    const ada = "did:zu:ada";
    const evRef = `${ada}~ev3`;

    const standaloneZutalk = start(zutalkApp, { me: ada, city, residents: [ada], offline: true, hangHost: true });
    standaloneZutalk.seed(ada, {
      type: "ev/event",
      key: "ev3",
      to: city,
      body: { title: "独立字幕讨论", start: 1_700_000_000_000, end: 1_700_003_600_000, place: "会议室", about: "" },
    });
    await standaloneZutalk.settle();
    const zutalkAlone = standaloneZutalk.model<{
      sources: { desk: { getSnapshot(): { loaded: boolean; events: ReadonlyMap<string, { hosts: readonly string[] }> } } };
    }>("zutalk");
    expect(zutalkAlone.sources.desk.getSnapshot().loaded).toBe(true);
    expect(zutalkAlone.sources.desk.getSnapshot().events.get(evRef)?.hosts).toEqual([ada]);
    standaloneZutalk.dispose();

    const standaloneEcho = start(echoApp, {
      me: ada,
      city,
      residents: [ada],
      services: {
        echo: async (call) =>
          call === "snapshot"
            ? {
                snapshot: JSON.stringify({
                  echo: {
                    loaded: true,
                    city: { id: city, name: "" },
                    me: ada,
                    viewerRole: "resident",
                    steward: false,
                    events: [],
                    myEvents: [],
                    untrackedEvents: [],
                    residents: [],
                    badgeOptions: [],
                    reports: [],
                    watches: [],
                    watchReports: [],
                    periods: {
                      "30d": {
                        key: "30d",
                        eventsCount: 0,
                        selfHostedCount: 0,
                        selfHostedRate: null,
                        totalRegistered: 0,
                        totalCame: 0,
                        retainedCount: 0,
                        retainedRate: null,
                        externalMentions: 0,
                        externalAuthors: 0,
                        pendingTotal: 0,
                      },
                      "90d": {
                        key: "90d",
                        eventsCount: 0,
                        selfHostedCount: 0,
                        selfHostedRate: null,
                        totalRegistered: 0,
                        totalCame: 0,
                        retainedCount: 0,
                        retainedRate: null,
                        externalMentions: 0,
                        externalAuthors: 0,
                        pendingTotal: 0,
                      },
                      all: {
                        key: "all",
                        eventsCount: 0,
                        selfHostedCount: 0,
                        selfHostedRate: null,
                        totalRegistered: 0,
                        totalCame: 0,
                        retainedCount: 0,
                        retainedRate: null,
                        externalMentions: 0,
                        externalAuthors: 0,
                        pendingTotal: 0,
                      },
                    },
                    categories: [],
                    covers: [],
                    service: null,
                    jobs: [],
                    accounts: [],
                    contents: [],
                    topics: [],
                    people: [],
                    sentiment: { positive: 0, neutral: 0, negative: 0, total: 0, positivePct: 0, neutralPct: 0, negativePct: 0 },
                    discoveredAccounts: [],
                  },
                  recap: {
                    loaded: true,
                    rows: [[evRef, { event: evRef, inCity: 0, outside: 0, pending: 0 }]],
                  },
                  domainGraph: { accountsByDid: {}, people: [], eventEchoes: {}, workEchoes: {} },
                }),
              }
            : {},
      },
    });
    await standaloneEcho.settle();
    const echoAloneEvQueries = standaloneEcho.queries.filter((q) => q.type === "ev/*").length;
    expect(echoAloneEvQueries).toBe(0);
    expect(
      standaloneEcho
        .model<{ sources: { recap: { getSnapshot(): { rows: ReadonlyMap<string, unknown> } } } }>("echo")
        .sources.recap.getSnapshot()
        .rows.has(evRef),
    ).toBe(true);
    standaloneEcho.dispose();

    const shared = start(eventsApp, {
      me: ada,
      city,
      residents: [ada],
      roles: ["coordinator"],
      offline: true,
      hangHost: true,
      services: { echo: async () => ({}) },
    });
    const startMs = shared.ctx.clock.now() - 7_200_000;
    shared.seed(ada, {
      type: "ev/event",
      key: "ev3",
      to: city,
      body: { title: "城邦共学沙龙", start: startMs, end: startMs + 3_600_000, place: "主厅", about: "" },
    });
    shared.seed(ada, {
      type: "space/item",
      key: "sp1",
      to: city,
      body: { name: "录音棚", kind: "room", rule: "open" },
    });
    shared.seed(ada, {
      type: "arc/item",
      key: "m1",
      to: city,
      body: { kind: "note", title: "沙龙纪要", text: "共学记录", event: evRef },
    });
    shared.seed(ada, {
      type: "tape/take",
      key: "t1",
      to: city,
      body: {
        title: "沙龙录音",
        event: evRef,
        start: startMs,
        parts: [{ n: 0, t0: 0, file: "bafkreiaaa", mime: "audio/webm", size: 128, dur: 5_000, lv: "55" }],
      },
    });
    await shared.settle();

    const evQueriesBefore = shared.queries.filter((q) => q.type?.startsWith("ev/")).length;

    zutalkApp.apply(shared.ctx as never);
    postApp.apply(shared.ctx as never);
    podcastApp.apply(shared.ctx as never);
    spacesApp.apply(shared.ctx as never);
    await shared.settle();

    const evQueriesAfter = shared.queries.filter((q) => q.type?.startsWith("ev/")).length;
    expect(evQueriesAfter).toBe(evQueriesBefore);

    const zutalkSnap = shared
      .model<{ sources: { desk: { getSnapshot(): { events: ReadonlyMap<string, { hosts: readonly string[] }> } } } }>("zutalk")
      .sources.desk.getSnapshot();
    expect(zutalkSnap.events.get(evRef)?.hosts).toEqual([ada]);

    const postSnap = shared
      .model<{ sources: { events: { getSnapshot(): { rows: ReadonlyMap<string, { title: string; materials: readonly string[] }> } } } }>(
        "post",
      )
      .sources.events.getSnapshot();
    expect(postSnap.rows.get(evRef)?.title).toBe("城邦共学沙龙");
    expect(postSnap.rows.get(evRef)?.materials).toEqual([`${ada}~m1`, `${ada}~t1`]);

    const podSnap = shared.model<{
      sources: {
        events: { getSnapshot(): { rows: ReadonlyMap<string, { title: string; takes: number }> } };
        studio: { getSnapshot(): { room?: { spaces: readonly { name: string }[] } } };
      };
    }>("podcast");
    expect(podSnap.sources.events.getSnapshot().rows.get(evRef)?.title).toBe("城邦共学沙龙");
    expect(podSnap.sources.events.getSnapshot().rows.get(evRef)?.takes).toBe(1);
    expect(podSnap.sources.studio.getSnapshot().room?.spaces.map((r) => r.name)).toEqual(["录音棚"]);

    const spacesSnap = shared
      .model<{ sources: { board: { getSnapshot(): { loaded: boolean; spaces: readonly { name: string }[] } } } }>("spaces")
      .sources.board.getSnapshot();
    expect(spacesSnap.loaded).toBe(true);
    expect(spacesSnap.spaces.map((s) => s.name)).toEqual(["录音棚"]);

    shared.dispose();
  });
});
