import { checkUnit } from "@pol/app-kit";
import { Cid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { Shows } from "../src/index.ts";
import { CITY_CARD_KEY, CITY_CARD_TYPE, plazaUnit } from "../src/units.ts";

const CITY = "did:zu:city";
const ALICE = "did:zu:alice";

const rec = (n: number, type: string, key: string, body: ValueMap, by = ALICE, to = CITY) => {
  const cid = Cid.parse(`bafyrei${"a".repeat(50)}${String.fromCharCode(97 + n)}a`);
  return {
    cid,
    header: {
      $type: "record" as const,
      v: 1 as const,
      by,
      to,
      type,
      key,
      at: 1000 + n,
      prev: [],
      body: cid,
      pub: "",
      sig: new Uint8Array(),
    },
    body,
  };
};

test("plazaUnit is order-invariant across events, archive, cards, names, city card, and shows", () => {
  const unit = plazaUnit(CITY, Shows);
  const res = checkUnit(
    unit,
    [
      rec(1, "plaza/show", `${ALICE}~ev1`, { on: true, pin: true }),
      rec(2, "ev/event", "ev1", { title: "Sandbox Launch", start: 2000, end: 3000, place: "Main Hall", about: "" }),
      rec(3, "arc/file", "p1", {
        kind: "image",
        title: "Opening",
        event: `${ALICE}~ev1`,
        file: { cid: "bafkreipic", type: "image/webp", size: 42 },
        w: 1200,
        h: 800,
      }),
      rec(4, "site/card", "card", { name: "Andy", bio: "历史地理研究", links: [] }),
      rec(5, "garden/name", "andy", {}),
      rec(6, CITY_CARD_TYPE, CITY_CARD_KEY, { name: "Zuzalu ChiangMai" }, CITY),
    ],
    [rec(7, "other/type", "x", { ok: true }), rec(8, "plaza/show", "y", {}, ALICE, "did:zu:other-city")],
  );
  expect(res.shows).toHaveLength(1);
  expect(res.cards).toHaveLength(1);
  expect(res.names.get(ALICE)).toBe("andy");
  expect(res.cityName).toBe("Zuzalu ChiangMai");
});
