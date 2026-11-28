import { checkUnit } from "@pol/app-kit";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { poapUnit } from "../src/units.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const GUEST = "did:zu:guest";
const NOW = Date.UTC(2026, 10, 18, 12, 0);

function held(by: string, type: string, key: string, to: string, at: number, body?: ValueMap) {
  const header: Header = {
    $type: "record",
    v: 1,
    type,
    key,
    by,
    to,
    at,
    prev: [],
    body: body === undefined ? null : bodyCid(body),
    pub: "zpub",
    sig: new Uint8Array(64),
  };
  return { cid: recordCid(header), header, body };
}

test("poapUnit is order-invariant and ignores unrelated records", () => {
  const drop = held(HOST, "poap/drop", "d1", CITY, NOW, {
    title: "Chiang Mai Night",
    frame: "stamp",
    mode: "secret",
    secret: "CNX",
    active: true,
  });
  const claim = held(GUEST, "poap/claim", `${HOST}~d1`, CITY, NOW + 10_000, { code: "CNX" });
  const grant = held(HOST, "poap/grant", `${HOST}~d1~${GUEST}`, CITY, NOW + 20_000, {
    drop: `${HOST}~d1`,
    who: GUEST,
    ok: true,
  });
  const unrelated = held(HOST, "notice/post", "n1", CITY, NOW + 30_000, { text: "hello" });

  const view = checkUnit(poapUnit(CITY), [drop, claim, grant], [unrelated]);
  expect(view.drops).toHaveLength(1);
  expect(view.claims).toHaveLength(1);
  expect(view.grants).toHaveLength(1);
});
