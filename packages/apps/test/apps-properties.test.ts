import { boot, type Profile } from "@pol/boot";
import { appId, type Listing, SHORT_NAME } from "@pol/contract/market";
import { deviceModules } from "@pol/device";
import fc from "fast-check";
import { afterEach, expect, test } from "vitest";
import type { AppsService } from "../src/index.ts";

const MODULES = {
  ...deviceModules,
  "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
  "@pol/views": async () => (await import("@pol/views")).ViewService,
};

const PUBLISHER = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const FILLS_MAX = 64;

const profile: Profile = {
  name: "test-device",
  kind: "device",
  layers: [{ source: "test", patches: [{ op: "insert", row: { id: "apps", name: "@pol/apps" } }] }],
};

function listing(name: string, v: string): Listing {
  return {
    id: appId(PUBLISHER, name),
    cid: `cid-${name}-${v}`,
    publisher: PUBLISHER,
    name,
    title: name,
    summary: "",
    version: v,
    notes: "",
    code: `(require) => ({ version: "${name}-${v}", apply() {} })`,
    grants: {},
    services: [],
    category: "AI",
    icon: "a-sheet",
    color: "blue",
    for: [],
    desk: true,
    at: 0,
  };
}

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
});

async function device(): Promise<{ apps: AppsService; changed: () => number }> {
  const running = await boot(profile, [], { modules: MODULES });
  stop = running.dispose;
  await running.loader.await();
  let changes = 0;
  running.ctx.on("apps/changed", () => {
    changes++;
  });
  return { apps: running.ctx.get("apps") as AppsService, changed: () => changes };
}

const nameArb = fc.constantFrom("events", "archive", "curate", "live", "post", "a1", "b-2");
const junkArb = fc.oneof(
  fc.constantFrom<unknown>("Events", "events archive", "events\u0000", "", "9lives", null, 7, true),
  fc.array(nameArb, { maxLength: 2 }),
  fc.dictionary(nameArb, fc.boolean(), { maxKeys: 2 }),
);
const fillsArb: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 5, arbitrary: fc.array(fc.oneof({ weight: 3, arbitrary: nameArb }, { weight: 1, arbitrary: junkArb }), { maxLength: 8 }) },
  { weight: 1, arbitrary: fc.array(fc.stringMatching(/^[a-z][a-z0-9]{0,3}$/), { minLength: 60, maxLength: 90 }) },
  { weight: 1, arbitrary: fc.constantFrom<unknown>(undefined, null, 7, "events", { events: true }) },
);

function keptFills(fills: unknown): readonly string[] | undefined {
  if (!Array.isArray(fills)) return undefined;
  const names = fills.filter((name): name is string => typeof name === "string" && SHORT_NAME.test(name));
  const kept = [...new Set(names)].sort().slice(0, FILLS_MAX);
  return kept.length > 0 ? kept : undefined;
}

test("an installed app's fills are the short names of its newest listing, each once and sorted, whatever arrives, and fills that say the same change nothing (fix 7a1a63881, fix 0969e5883, fix 5a2e05581)", async () => {
  const { apps, changed } = await device();
  const base = listing("aide", "0.1.1");
  await apps.install(base, CITY, {});
  await fc.assert(
    fc.asyncProperty(fillsArb, fc.infiniteStream(fc.nat()), async (fills, picks) => {
      await apps.follow([{ ...base, fills } as Listing]);
      const kept = keptFills(fills);
      expect(apps.installed(base.id)?.fills).toEqual(kept);
      const turn = picks[Symbol.iterator]();
      const again = [...(kept ?? []), ...(kept ?? [])].map((name) => ({ name, at: turn.next().value as number }));
      const shuffled = again.sort((a, b) => a.at - b.at).map((entry) => entry.name);
      const before = changed();
      await apps.follow([{ ...base, fills: shuffled }]);
      expect(apps.installed(base.id)?.fills).toEqual(kept);
      expect(changed()).toBe(before);
    }),
    { numRuns: 100 },
  );
});

test("a newer version of an app that is here never moves a tile, whichever app it is and however it arrives (fix 87cc2bea5)", async () => {
  const { apps } = await device();
  const names = ["a", "b", "c", "d", "e"];
  const first = names.map((name) => listing(name, "1.0.0"));
  await apps.applyDefaults(CITY, first, new Set(first.map((entry) => entry.id)));
  const ids = (): string[] => apps.list().map((app) => app.id);
  const stood = ids();
  expect(stood).toEqual(first.map((entry) => entry.id));
  let release = 0;
  await fc.assert(
    fc.asyncProperty(fc.array(fc.tuple(fc.constantFrom(...names), fc.boolean()), { minLength: 1, maxLength: 4 }), async (steps) => {
      for (const [name, followed] of steps) {
        release += 1;
        const next = listing(name, `1.0.${release}`);
        if (followed) await apps.follow([next]);
        else await apps.install(next, CITY, {});
        expect(apps.installed(next.id)?.version).toBe(next.version);
        expect(ids()).toEqual(stood);
      }
    }),
    { numRuns: 25 },
  );
}, 20_000);
