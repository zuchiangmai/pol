import { checkUnit, type HeldRecord } from "@pol/app-kit";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { gardenUnit } from "../src/units.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada";

function held(opts: { by?: string; to?: string; type: string; key: string; at: number; body?: ValueMap }): HeldRecord {
  const header: Header = {
    $type: "record",
    v: 1,
    by: opts.by ?? ADA,
    ...(opts.to !== undefined ? { to: opts.to } : {}),
    type: opts.type,
    key: opts.key,
    at: opts.at,
    prev: [],
    body: opts.body === undefined ? null : bodyCid(opts.body),
    pub: "zpub",
    sig: new Uint8Array(64),
  };
  return { cid: recordCid(header), header, body: opts.body };
}

test("gardenUnit folds cards, versions, and names order-invariantly and ignores unrelated records", () => {
  const unit = gardenUnit(CITY);
  const records: HeldRecord[] = [
    held({ to: CITY, type: "site/card", key: "card", at: 100, body: { name: "阿达", bio: "旧", links: [] } }),
    held({ to: CITY, type: "site/card", key: "card", at: 200, body: { name: "阿达", bio: "新", links: [] } }),
    held({ to: CITY, type: "site/page", key: "home", at: 150, body: { title: "首页", text: "一" } }),
    held({ to: CITY, type: "site/index", key: "site", at: 160, body: { root: "home", pages: ["home"], cids: [], style: {}, files: {} } }),
    held({ to: CITY, type: "garden/name", key: "oldname", at: 100, body: {} }),
    held({ to: CITY, type: "garden/name", key: "ada", at: 250, body: {} }),
  ];
  const unrelated: HeldRecord[] = [
    held({ to: "did:zu:other", type: "site/card", key: "card", at: 300, body: { name: "他城", bio: "", links: [] } }),
    held({ to: CITY, type: "ev/event", key: "e1", at: 300, body: { title: "活动" } }),
  ];

  const slice = checkUnit(unit, records, unrelated);
  expect(slice.people.get(ADA)?.card?.body.bio).toBe("新");
  expect(slice.people.get(ADA)?.indexes).toHaveLength(1);
  expect(slice.names.get(ADA)).toBe("ada");
});
