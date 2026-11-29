import { MARKET_SHARED } from "@pol/app-kit/platform";
import { loadInCompartment, SandboxError } from "@pol/boot/sandbox";
import type { Unit } from "@pol/contract/projection";
import type { Model, Source } from "@pol/contract/source";
import { ViewService } from "@pol/views";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { Context } from "cordis";
import { expect, test, vi } from "vitest";
import { CityService } from "../src/city.ts";
import { ClockService } from "../src/clock.ts";
import { KeyService } from "../src/keys.ts";
import { ProjectionService } from "../src/projections.ts";
import { RecordClient } from "../src/records.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";

test("cross-app domain.events shares one read-only ProjectionSource across sibling plugins without duplicating projection folds", async () => {
  const root = new Context();
  await root.plugin(KeyService, { sensitive: [] });
  await root.plugin(RecordClient, { directory: "https://dir.test", dev: true, keep: "memory", name: "shared-domain-test" });
  await root.plugin(CityService, { city: CITY, label: "TestCity", freshMs: 5000 });
  await root.plugin(ClockService);
  await root.plugin(ProjectionService);
  await root.plugin(ViewService);
  root.keys.load({ did: ALICE, signer: secretKeySigner(randomSecretKey()) });

  const writer = root.intercept("keys", { types: ["ev/event"] });
  await writer.store.write({
    type: "ev/event",
    key: "ev-1",
    to: CITY,
    body: { title: "Chiang Mai Sync", start: 1_764_100_000_000 },
  });

  let registeredUnits = 0;
  let foldApplications = 0;
  const origRegister = root.projections.register.bind(root.projections);
  root.projections.register = <S, V = S>(unit: Unit<S, V>) => {
    registeredUnits += 1;
    const wrapped: Unit<S, V> = {
      ...unit,
      apply(state, rec) {
        foldApplications += 1;
        return unit.apply(state, rec);
      },
    };
    return origRegister(wrapped);
  };

  const eventsBundle = `
    (require) => {
      const { derive } = require("@pol/app-kit");
      return {
        name: "events",
        inject: ["projections", "views"],
        apply(ctx) {
          const calendar = ctx.projections.register({
            key: "events.shared-calendar",
            reads: [{ to: "${CITY}", type: "ev/event" }],
            settleMs: 0,
            version: 1,
            init: () => [],
            apply(state, rec) {
              if (!rec.body || typeof rec.body.title !== "string") return state;
              return [...state, { key: rec.header.key, title: rec.body.title }].sort((a, b) => a.key.localeCompare(b.key));
            },
            view: (state) => state,
          });
          const upcoming = derive([calendar], (items) => items.map((x) => x.title));
          ctx.provide("domain.events", { calendar, upcoming });
          ctx.views.show("events", { sources: { calendar, upcoming } });
        },
      };
    }
  `;

  const digestBundle = `
    (require) => {
      const { derive } = require("@pol/app-kit");
      return {
        name: "plaza-digest",
        inject: { required: ["views"], optional: ["domain.events"] },
        apply(ctx) {
          const domainEvents = ctx["domain.events"];
          if (!domainEvents) throw new Error("missing domain.events");
          const summary = derive([domainEvents.upcoming], (titles) => ({
            count: titles.length,
            headline: titles.join(" / "),
          }));
          ctx.views.show("plaza-digest", { sources: { summary } });
        },
      };
    }
  `;

  const eventsFiber = root.plugin(loadInCompartment("events", eventsBundle, { shared: MARKET_SHARED }));
  await eventsFiber;
  const digestFiber = root.plugin(loadInCompartment("plaza-digest", digestBundle, { shared: MARKET_SHARED }));
  await digestFiber;

  expect(registeredUnits).toBe(1);

  const digestModel = root.get("model.plaza-digest") as Model & {
    readonly sources: { readonly summary: Source<{ readonly count: number; readonly headline: string }> };
  };

  let digestTurns = 0;
  const stopSub = digestModel.sources.summary.subscribe(() => {
    digestTurns += 1;
  });

  await vi.waitFor(() => {
    expect(digestModel.sources.summary.getSnapshot()).toEqual({
      count: 1,
      headline: "Chiang Mai Sync",
    });
  });
  expect(foldApplications).toBe(1);

  const turnsBeforeSecond = digestTurns;
  await writer.store.write({
    type: "ev/event",
    key: "ev-2",
    to: CITY,
    body: { title: "WebCrypto Workshop", start: 1_764_200_000_000 },
  });

  await vi.waitFor(() => {
    expect(digestModel.sources.summary.getSnapshot()).toEqual({
      count: 2,
      headline: "Chiang Mai Sync / WebCrypto Workshop",
    });
  });

  expect(registeredUnits).toBe(1);
  expect(foldApplications).toBe(2);
  expect(digestTurns - turnsBeforeSecond).toBe(1);

  let spoofErr: unknown;
  await root.plugin(
    loadInCompartment(
      "rogue",
      `(require) => ({
        inject: ["views"],
        apply(ctx) {
          ctx.views.show("rogue", { sources: {} });
        },
      })`,
      { shared: MARKET_SHARED },
    ),
  );
  try {
    const badPlugin = loadInCompartment(
      "spoof",
      `(require) => ({
        apply(ctx) {
          ctx.provide("keys", { fake: { getSnapshot: () => null, subscribe: () => () => {} } });
        },
      })`,
      { shared: MARKET_SHARED },
    );
    badPlugin.apply(root, undefined);
  } catch (err) {
    spoofErr = err;
  }
  expect(spoofErr).toBeInstanceOf(SandboxError);

  stopSub();
  await digestFiber.dispose();
  await eventsFiber.dispose();
  expect(root.get("domain.events")).toBeUndefined();
  await root.fiber.dispose();
});
