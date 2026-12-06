import fc from "fast-check";
import { expect, test } from "vitest";
import { standingOf } from "../src/client/common.tsx";
import type { T } from "../src/client/page.tsx";
import type { SolaBind, SolaEvent, SolaSent, SolaStatus } from "../src/model.ts";

const CITY = "did:zu:city";
const REF = "did:zu:bob~talk";
const t = ((text: string) => text) as T;

const event: SolaEvent = {
  id: REF,
  polis: CITY,
  host: "did:zu:bob",
  title: "Night talk",
  about: "",
  start: 1,
  end: 2,
  tz: "",
  place: "",
  scope: "public",
  review: "ok",
  state: "upcoming",
  stateFrom: "",
  src: null,
  srcHosts: [],
  trash: false,
  plan: null,
  image: "",
  pending: false,
  space: null,
};

const bind: SolaBind = {
  rec: "bind",
  by: CITY,
  at: 1,
  group: { id: "42", name: "c", nickname: "Our City" } as SolaBind["group"],
  account: null,
  via: "",
};
const rule = { rec: "rule", policy: "auto" as const, kind: "meetup", venues: {}, names: {} };
const picks = { host: null, city: null, venue: null, kind: null, pending: false };

test("an event's Social Layer row links only to an https address, kept letter for letter, and to nothing otherwise (fix 564dadfce)", () => {
  const urlArb = fc.oneof(
    fc.webUrl({ validSchemes: ["https", "http", "ftp"] }),
    fc.string().map((rest) => `javascript:${rest}`),
    fc.string().map((rest) => `data:text/html,${rest}`),
    fc.string().map((rest) => `//sola.day/${rest}`),
    fc.string(),
  );
  const stateArb = fc.constantFrom<SolaSent["state"]>("sent", "queued", "pending", "unlisted", "cancelled", "failed");
  fc.assert(
    fc.property(urlArb, stateArb, (url, state) => {
      const status: SolaStatus = {
        on: true,
        here: true,
        broken: false,
        account: null,
        host: "",
        events: { [REF]: { state, url } },
        auto: null,
      };
      const shown = standingOf({ bind, status, rule, picks }, event, t);
      let https = false;
      try {
        https = new URL(url).protocol === "https:";
      } catch {
        https = false;
      }
      expect(shown?.url).toBe(https ? url : "");
    }),
    { numRuns: 200 },
  );
});
