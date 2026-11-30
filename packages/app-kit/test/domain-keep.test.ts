import * as bulletinApp from "@pol-market/bulletin";
import * as eventsApp from "@pol-market/events";
import * as poapApp from "@pol-market/poap";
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
});
