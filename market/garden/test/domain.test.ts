import type { Source } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { appSurface, guarded, SandboxError } from "@pol/boot/sandbox";
import { Context } from "cordis";
import { expect, test } from "vitest";
import * as garden from "../src/index.ts";
import type { Garden } from "../src/model.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada";

function taggedSurface(value: object): object {
  const keys = Object.keys(value);
  return Object.defineProperties(Object.create(Object.getPrototypeOf(value) as object | null), {
    ...Object.getOwnPropertyDescriptors(value),
    [appSurface]: { value: Object.freeze(keys), enumerable: false },
  });
}

test("domain.garden exposes read-only garden source offline while host hangs and revokes cleanly on dispose", async () => {
  const device = start(garden, { me: ADA, city: CITY, roles: ["coordinator"], residents: [ADA], offline: true, hangHost: true });
  device.seed(ADA, { type: "garden/name", key: "ada", to: CITY, body: {} });

  const dom = (device.ctx as unknown as Record<string, unknown>)["domain.garden"] as { readonly garden: Source<Garden> } | undefined;
  expect(dom).toBeDefined();
  if (!dom) return;

  expect(typeof dom.garden.getSnapshot).toBe("function");
  expect(typeof dom.garden.subscribe).toBe("function");
  expect("set" in dom.garden).toBe(false);
  expect(dom.garden.getSnapshot().me).toBe(ADA);

  await device.settle();
  const snap = dom.garden.getSnapshot();
  expect(snap.read).toBe(true);
  expect(snap.handle).toBe("ada");

  device.dispose();
  expect(device.activeUnits()).toBe(0);
  expect((device.ctx as unknown as Record<string, unknown>)["domain.garden"]).toBeUndefined();
});

test("domain.garden passes sandbox domainSurface read-only checks via guarded()", async () => {
  const host = start({ apply() {} }, { me: ADA, city: CITY, roles: ["coordinator"], residents: [ADA], offline: true, hangHost: true });
  const root = new Context();
  for (const key of ["store", "city", "clock", "projections", "views", "garden", "data", "random", "files"]) {
    const svc = Reflect.get(host.ctx, key) as object | undefined;
    if (svc) root.provide(key, taggedSurface(svc));
  }

  const provider = root.use(guarded(garden, "garden"));
  await provider;

  const mounted = root.get("domain.garden") as Record<string, unknown> | undefined;
  expect(mounted).toBeDefined();
  expect(Array.isArray(Reflect.get(mounted ?? {}, appSurface))).toBe(true);

  let setThrew = false;
  let initialMe = "";
  await root.use(
    guarded(
      {
        inject: ["domain.garden"],
        apply(ctx: Context) {
          const dom = Reflect.get(ctx, "domain.garden") as { readonly garden: Source<Garden> };
          expect("set" in dom.garden).toBe(false);
          initialMe = dom.garden.getSnapshot().me;
          try {
            Reflect.set(dom as object, "garden", () => {});
          } catch (err) {
            setThrew = err instanceof SandboxError;
          }
        },
      },
      "garden-consumer",
    ),
  );
  expect(initialMe).toBe(ADA);
  expect(setThrew).toBe(true);

  await provider.dispose();
  expect(root.get("domain.garden")).toBeUndefined();
  await root.fiber.dispose();
  host.dispose();
  expect(host.activeUnits()).toBe(0);
});
