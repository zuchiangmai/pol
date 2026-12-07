import { appId } from "@pol/contract/market";
import fc from "fast-check";
import { expect, test } from "vitest";
import { type AppAsked, addressOf, cameForApp, inWorkshop, placeOf } from "../src/client/address.ts";

const RESERVED = new Set(["installed", "system", "app"]);
const nameArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,11}$/).filter((name) => !RESERVED.has(name));
const idArb = fc.stringMatching(/^[a-z0-9]{4,16}$/);
const askedArb: fc.Arbitrary<AppAsked> = fc.oneof(
  nameArb.map((name) => ({ name })),
  fc.record({ name: nameArb, id: idArb }),
  idArb.map((id) => ({ name: "", id })),
);
const pathArb = fc.oneof(
  fc.constantFrom("", "installed", "system"),
  nameArb,
  idArb.map((id) => `app/${id}`),
  idArb.map((id) => `installed/${id}`),
  fc.array(nameArb, { minLength: 2, maxLength: 4 }).map((parts) => parts.join("/")),
);

function ownPages(asked: AppAsked): readonly string[] {
  const id = asked.id ?? appId("pol", asked.name);
  return asked.name === "" ? [`app/${id}`] : [asked.name, `app/${id}`];
}

test("an app a person came for is an errand only on that app's own workshop page, so no other page sends them back when it arrives (fix a1fc3e47b)", () => {
  fc.assert(
    fc.property(askedArb, pathArb, fc.boolean(), (asked, path, here) => {
      const keys: string[] = [];
      const got = cameForApp(
        "/from",
        path,
        () => asked,
        (key) => {
          keys.push(key);
          return here;
        },
      );
      if (ownPages(asked).includes(path)) {
        expect(got).toEqual(here ? undefined : asked);
        expect(keys).toEqual([asked.name === "" ? asked.id : asked.name]);
        expect(placeOf(inWorkshop(addressOf(path)) ?? "none/none/none")).toEqual(placeOf(path));
      } else {
        expect(got).toBeUndefined();
        expect(keys).toEqual([]);
      }
      expect(
        cameForApp(
          undefined,
          path,
          () => asked,
          () => here,
        ),
      ).toBeUndefined();
      expect(
        cameForApp(
          "/from",
          path,
          () => undefined,
          () => here,
        ),
      ).toBeUndefined();
    }),
    { numRuns: 200 },
  );
});
