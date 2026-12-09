import type { Source } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { appSurface, guarded, SandboxError } from "@pol/boot/sandbox";
import { Context } from "cordis";
import { expect, test } from "vitest";
import * as spaces from "../src/index.ts";
import type { SpacesBoard } from "../src/model.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada";

function taggedSurface(value: object): object {
  const keys = Object.keys(value);
  return Object.defineProperties(Object.create(Object.getPrototypeOf(value) as object | null), {
    ...Object.getOwnPropertyDescriptors(value),
    [appSurface]: { value: Object.freeze(keys), enumerable: false },
  });
}

test("domain.spaces exposes read-only board source offline while host hangs and revokes cleanly on dispose", async () => {
  const device = start(spaces, { me: ADA, city: CITY, roles: ["coordinator"], residents: [ADA], offline: true, hangHost: true });
  device.seed(ADA, { type: "space/item", key: "sp1", to: CITY, body: { name: "Studio", kind: "room", rule: "direct" } });

  const dom = (device.ctx as unknown as Record<string, unknown>)["domain.spaces"] as { readonly board: Source<SpacesBoard> } | undefined;
  expect(dom).toBeDefined();
  if (!dom) return;

  expect(typeof dom.board.getSnapshot).toBe("function");
  expect(typeof dom.board.subscribe).toBe("function");
  expect("set" in dom.board).toBe(false);
  expect(dom.board.getSnapshot().spaces).toEqual([]);

  await device.settle();
  const snap = dom.board.getSnapshot();
  expect(snap.loaded).toBe(true);
  expect(snap.spaces.map((s) => s.name)).toEqual(["Studio"]);

  device.dispose();
  expect(device.activeUnits()).toBe(0);
  expect((device.ctx as unknown as Record<string, unknown>)["domain.spaces"]).toBeUndefined();
});

test("domain.spaces passes sandbox domainSurface read-only checks via guarded()", async () => {
  const host = start({ apply() {} }, { me: ADA, city: CITY, roles: ["coordinator"], residents: [ADA], offline: true, hangHost: true });
  const root = new Context();
  for (const key of ["store", "city", "clock", "projections", "views", "files", "data", "random"]) {
    const svc = Reflect.get(host.ctx, key) as object | undefined;
    if (svc) root.provide(key, taggedSurface(svc));
  }

  const provider = root.use(guarded(spaces, "spaces"));
  await provider;

  const mounted = root.get("domain.spaces") as Record<string, unknown> | undefined;
  expect(mounted).toBeDefined();
  expect(Array.isArray(Reflect.get(mounted ?? {}, appSurface))).toBe(true);

  let setThrew = false;
  let initialSpacesCount = -1;
  await root.use(
    guarded(
      {
        inject: ["domain.spaces"],
        apply(ctx: Context) {
          const dom = Reflect.get(ctx, "domain.spaces") as { readonly board: Source<SpacesBoard> };
          expect("set" in dom.board).toBe(false);
          initialSpacesCount = dom.board.getSnapshot().spaces.length;
          try {
            Reflect.set(dom as object, "board", () => {});
          } catch (err) {
            setThrew = err instanceof SandboxError;
          }
        },
      },
      "spaces-consumer",
    ),
  );
  expect(initialSpacesCount).toBe(0);
  expect(setThrew).toBe(true);

  await provider.dispose();
  expect(root.get("domain.spaces")).toBeUndefined();
  await root.fiber.dispose();
  host.dispose();
  expect(host.activeUnits()).toBe(0);
});
