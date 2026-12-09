import type { Source } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { appSurface, guarded, SandboxError } from "@pol/boot/sandbox";
import { Context } from "cordis";
import { expect, test } from "vitest";
import * as who from "../src/index.ts";
import type { WhoBoard, WhoSpace } from "../src/model.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada";
const BOB = "did:zu:bob";

function taggedSurface(value: object): object {
  const keys = Object.keys(value);
  return Object.defineProperties(Object.create(Object.getPrototypeOf(value) as object | null), {
    ...Object.getOwnPropertyDescriptors(value),
    [appSurface]: { value: Object.freeze(keys), enumerable: false },
  });
}

test("domain.who exposes read-only sources offline while host hangs and revokes cleanly on dispose", async () => {
  const device = start(who, { me: ADA, city: CITY, roles: ["coordinator"], residents: [ADA, BOB], offline: true, hangHost: true });
  device.seed(BOB, { type: "site/card", key: "card", to: CITY, body: { name: "Bob", bio: "", links: [] } });

  const dom = (device.ctx as unknown as Record<string, unknown>)["domain.who"] as
    | {
        readonly board: Source<WhoBoard>;
        readonly names: Source<ReadonlyMap<string, string>>;
        readonly spaces: Source<ReadonlyMap<string, WhoSpace>>;
      }
    | undefined;
  expect(dom).toBeDefined();
  if (!dom) return;

  for (const src of [dom.board, dom.names, dom.spaces]) {
    expect(typeof src.getSnapshot).toBe("function");
    expect(typeof src.subscribe).toBe("function");
    expect("set" in src).toBe(false);
    expect(src.getSnapshot()).toBeDefined();
  }

  await device.settle();
  expect(dom.board.getSnapshot().loaded).toBe(true);
  expect(dom.board.getSnapshot().residents.map((r) => r.did)).toEqual([ADA, BOB]);
  expect(dom.names.getSnapshot().get(BOB)).toBe("Bob");

  device.dispose();
  expect(device.activeUnits()).toBe(0);
  expect((device.ctx as unknown as Record<string, unknown>)["domain.who"]).toBeUndefined();
});

test("domain.who passes sandbox domainSurface read-only checks via guarded()", async () => {
  const host = start({ apply() {} }, { me: ADA, city: CITY, roles: ["coordinator"], residents: [ADA], offline: true, hangHost: true });
  const root = new Context();
  for (const key of ["store", "city", "clock", "projections", "views", "data", "random", "garden"]) {
    const svc = Reflect.get(host.ctx, key) as object | undefined;
    if (svc) root.provide(key, taggedSurface(svc));
  }

  const provider = root.use(guarded(who, "who"));
  await provider;

  const mounted = root.get("domain.who") as Record<string, unknown> | undefined;
  expect(mounted).toBeDefined();
  expect(Array.isArray(Reflect.get(mounted ?? {}, appSurface))).toBe(true);

  let setThrew = false;
  let memberSnapshotOk = false;
  await root.use(
    guarded(
      {
        inject: ["domain.who"],
        apply(ctx: Context) {
          const dom = Reflect.get(ctx, "domain.who") as Record<string, Source<unknown>>;
          for (const key of ["board", "names", "spaces"]) {
            const src = dom[key];
            expect(src).toBeDefined();
            expect("set" in (src as object)).toBe(false);
            expect(src?.getSnapshot()).toBeDefined();
          }
          memberSnapshotOk = true;
          try {
            Reflect.set(dom as object, "spaces", () => {});
          } catch (err) {
            setThrew = err instanceof SandboxError;
          }
        },
      },
      "who-consumer",
    ),
  );
  expect(memberSnapshotOk).toBe(true);
  expect(setThrew).toBe(true);

  await provider.dispose();
  expect(root.get("domain.who")).toBeUndefined();
  await root.fiber.dispose();
  host.dispose();
  expect(host.activeUnits()).toBe(0);
});
