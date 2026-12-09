import type { Source } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { appSurface, guarded, SandboxError } from "@pol/boot/sandbox";
import { Context } from "cordis";
import { expect, test } from "vitest";
import * as card from "../src/index.ts";
import type { CardSnap } from "../src/model.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada";

function taggedSurface(value: object): object {
  const keys = Object.keys(value);
  return Object.defineProperties(Object.create(Object.getPrototypeOf(value) as object | null), {
    ...Object.getOwnPropertyDescriptors(value),
    [appSurface]: { value: Object.freeze(keys), enumerable: false },
  });
}

test("domain.card exposes read-only cards source offline while host hangs and revokes cleanly on dispose", async () => {
  const device = start(card, { me: ADA, city: CITY, roles: ["coordinator"], residents: [ADA], offline: true, hangHost: true });
  device.seed(ADA, { type: "site/card", key: "card", to: CITY, body: { name: "Ada", bio: "Builder", links: [] } });

  const dom = (device.ctx as unknown as Record<string, unknown>)["domain.card"] as { readonly cards: Source<CardSnap> } | undefined;
  expect(dom).toBeDefined();
  if (!dom) return;

  expect(typeof dom.cards.getSnapshot).toBe("function");
  expect(typeof dom.cards.subscribe).toBe("function");
  expect("set" in dom.cards).toBe(false);
  expect(dom.cards.getSnapshot().me).toBe(ADA);

  await device.settle();
  expect(dom.cards.getSnapshot().people[ADA]?.name).toBe("Ada");

  device.dispose();
  expect(device.activeUnits()).toBe(0);
  expect((device.ctx as unknown as Record<string, unknown>)["domain.card"]).toBeUndefined();
});

test("domain.card passes sandbox domainSurface read-only checks via guarded()", async () => {
  const host = start({ apply() {} }, { me: ADA, city: CITY, roles: ["coordinator"], residents: [ADA], offline: true, hangHost: true });
  const root = new Context();
  for (const key of ["store", "city", "clock", "projections", "views", "files"]) {
    const svc = Reflect.get(host.ctx, key) as object | undefined;
    if (svc) root.provide(key, taggedSurface(svc));
  }

  const provider = root.use(guarded(card, "card"));
  await provider;

  const mounted = root.get("domain.card") as Record<string, unknown> | undefined;
  expect(mounted).toBeDefined();
  expect(Array.isArray(Reflect.get(mounted ?? {}, appSurface))).toBe(true);

  let setThrew = false;
  let initialMe = "";
  await root.use(
    guarded(
      {
        inject: ["domain.card"],
        apply(ctx: Context) {
          const dom = Reflect.get(ctx, "domain.card") as { readonly cards: Source<CardSnap> };
          expect("set" in dom.cards).toBe(false);
          initialMe = dom.cards.getSnapshot().me;
          try {
            Reflect.set(dom as object, "cards", () => {});
          } catch (err) {
            setThrew = err instanceof SandboxError;
          }
        },
      },
      "card-consumer",
    ),
  );
  expect(initialMe).toBe(ADA);
  expect(setThrew).toBe(true);

  await provider.dispose();
  expect(root.get("domain.card")).toBeUndefined();
  await root.fiber.dispose();
  host.dispose();
  expect(host.activeUnits()).toBe(0);
});
