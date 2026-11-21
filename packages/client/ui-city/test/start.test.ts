// A page starts as the city its host names, else the one this device saw last, else the one the build names; with
// none it asks again and never starts as a city nobody named (start.ts).

import { expect, test } from "vitest";
import { startCity, untilCity } from "../src/start.ts";

const A = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const B = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";

test("the host's word comes first, then the city seen last, then the build's", () => {
  expect(startCity({ did: A, name: "甲" }, { did: B }, undefined)).toEqual({ did: A, name: "甲" });
  expect(startCity(undefined, { did: B }, A)).toEqual({ did: B });
  expect(startCity(undefined, undefined, A)).toEqual({ did: A });
});

test("with nothing to go by there is no city to start as", () => {
  expect(startCity(undefined, undefined, undefined)).toBeUndefined();
  expect(startCity({ did: 7 }, { name: "x" }, "")).toBeUndefined();
});

test("offline with a city seen before, the page starts at once without asking again", async () => {
  let asks = 0;
  const slept: number[] = [];
  const got = await untilCity(
    async () => {
      asks++;
      return undefined;
    },
    { did: B, name: "乙" },
    undefined,
    async (ms) => {
      slept.push(ms);
    },
  );
  expect(got).toEqual({ asked: undefined, running: { did: B, name: "乙" } });
  expect(asks).toBe(1);
  expect(slept).toEqual([]);
});

test("a host that does not answer the first time (restarting) is asked again until it names its city", async () => {
  const answers = [undefined, undefined, undefined, { did: A, name: "甲" }];
  const slept: number[] = [];
  const got = await untilCity(
    async () => answers.shift(),
    undefined,
    undefined,
    async (ms) => {
      slept.push(ms);
    },
  );
  expect(got.running).toEqual({ did: A, name: "甲" });
  expect(got.asked).toEqual({ did: A, name: "甲" });
  expect(slept).toEqual([1000, 2000, 4000]);
});
