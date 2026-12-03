import { checkUnit, type HeldRecord } from "@pol/app-kit";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { gardenEventsUnit, gardenMaterialsUnit, gardenUnit } from "../src/units.ts";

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
    held({
      to: CITY,
      type: "site/curation",
      key: "c1",
      at: 260,
      body: { title: "阅读单", note: "精选", enabled: true, items: [] },
    }),
    held({ to: CITY, type: "garden/featured", key: "_config", at: 270, body: { handles: ["ada"] } }),
  ];
  const unrelated: HeldRecord[] = [
    held({ to: "did:zu:other", type: "site/card", key: "card", at: 300, body: { name: "他城", bio: "", links: [] } }),
    held({ to: CITY, type: "ev/event", key: "e1", at: 300, body: { title: "活动" } }),
  ];

  const slice = checkUnit(unit, records, unrelated);
  expect(slice.people.get(ADA)?.card?.body.bio).toBe("新");
  expect(slice.people.get(ADA)?.indexes).toHaveLength(1);
  expect(slice.people.get(ADA)?.curations.get("c1")?.body.title).toBe("阅读单");
  expect(slice.featuredRecords).toHaveLength(1);
  expect(slice.names.get(ADA)).toBe("ada");
});

test("gardenEventsUnit and gardenMaterialsUnit fold order-invariantly", () => {
  const evUnit = gardenEventsUnit(CITY);
  const evRecords: HeldRecord[] = [
    held({
      to: CITY,
      type: "ev/event",
      key: "e1",
      at: 100,
      body: { title: "工作坊", start: 1000, end: 2000, place: "庭院", about: "交流" },
    }),
  ];
  const evUnrelated: HeldRecord[] = [
    held({ to: CITY, type: "site/card", key: "card", at: 200, body: { name: "阿达", bio: "", links: [] } }),
  ];
  expect(checkUnit(evUnit, evRecords, evUnrelated)).toHaveLength(1);

  const matUnit = gardenMaterialsUnit(CITY);
  const matRecords: HeldRecord[] = [held({ to: CITY, type: "arc/channel", key: "ch1", at: 100, body: { title: "声音专题" } })];
  const matUnrelated: HeldRecord[] = [held({ to: "did:zu:other", type: "arc/channel", key: "ch2", at: 200, body: { title: "他城" } })];
  const matSlice = checkUnit(matUnit, matRecords, matUnrelated);
  expect(typeof matSlice.resolve).toBe("function");
});
