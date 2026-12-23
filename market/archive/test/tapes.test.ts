import type { Take, TranscriptFile } from "@pol/app-kit";
import { expect, test } from "vitest";
import { type TapeMemo, tapesOf } from "../src/fold.ts";

const take = (cid: string): Take => ({
  cid,
  by: "did:zu:ada",
  key: "t1",
  at: 1,
  to: "did:zu:city",
  pending: false,
  body: { event: "did:zu:host~e1", title: "开幕夜", start: 1000, text: { file: "bafytext", size: 10 } } as Take["body"],
});
const transcript: TranscriptFile = { segs: [{ t: 0, d: 900, sp: "", text: "大家好" }] };
const here = (ref: string): string => ref;

test("a take that has not changed is the recording drawn before; a transcript that came, or a new record, draws it anew", () => {
  const memo: TapeMemo = new Map();
  const none = { takes: [take("c1")], transcripts: new Map<string, TranscriptFile>(), translations: new Map() };
  const first = tapesOf(none, here, memo).get("did:zu:ada~t1");
  expect(first?.segs).toEqual([]);
  expect(tapesOf(none, here, memo).get("did:zu:ada~t1")).toBe(first);

  const read = { ...none, transcripts: new Map([["bafytext", transcript]]) };
  const withText = tapesOf(read, here, memo).get("did:zu:ada~t1");
  expect(withText).not.toBe(first);
  expect(withText?.segs.map((s) => s.text)).toEqual(["大家好"]);
  expect(tapesOf(read, here, memo).get("did:zu:ada~t1")).toBe(withText);

  const edited = tapesOf({ ...read, takes: [take("c2")] }, here, memo).get("did:zu:ada~t1");
  expect(edited).not.toBe(withText);
  expect(tapesOf(read, here).get("did:zu:ada~t1")).not.toBe(tapesOf(read, here).get("did:zu:ada~t1"));
});

test("primary transcript gap patches (lang='') accept only author or city and ignore stale patches on city venue takes", () => {
  const city = "did:zu:city";
  const authorTake = take("c1");
  const cityTake: Take = {
    cid: "c-venue",
    by: city,
    key: "venue-take-1",
    at: 100,
    to: city,
    pending: false,
    body: { event: "did:zu:host~e1", title: "Venue", start: 1000 } as Take["body"],
  };
  const translations = new Map([
    ["f-city", { lang: "", segs: [{ t: 60_000, text: "City gap fill" }] }],
    ["f-author", { lang: "", segs: [{ t: 70_000, text: "Author patch" }] }],
    ["f-other", { lang: "", segs: [{ t: 80_000, text: "Untrusted resident" }] }],
    ["f-stale", { lang: "", segs: [{ t: 10_000, text: "Stale venue patch" }] }],
    ["f-fresh", { lang: "", segs: [{ t: 20_000, text: "Fresh venue patch" }] }],
  ]);
  const extraTrs = [
    {
      cid: "tr1",
      by: city,
      key: "k1",
      at: 10,
      to: city,
      pending: false,
      body: { take: "did:zu:ada~t1", lang: "", file: "f-city", size: 10 },
    },
    {
      cid: "tr2",
      by: "did:zu:ada",
      key: "k2",
      at: 11,
      to: city,
      pending: false,
      body: { take: "did:zu:ada~t1", lang: "", file: "f-author", size: 10 },
    },
    {
      cid: "tr3",
      by: "did:zu:mallory",
      key: "k3",
      at: 12,
      to: city,
      pending: false,
      body: { take: "did:zu:ada~t1", lang: "", file: "f-other", size: 10 },
    },
    {
      cid: "tr4",
      by: city,
      key: "k4",
      at: 50,
      to: city,
      pending: false,
      body: { take: `${city}~venue-take-1`, lang: "", file: "f-stale", size: 10 },
    },
    {
      cid: "tr5",
      by: city,
      key: "k5",
      at: 120,
      to: city,
      pending: false,
      body: { take: `${city}~venue-take-1`, lang: "", file: "f-fresh", size: 10 },
    },
  ];
  const tapes = tapesOf(
    { takes: [authorTake, cityTake], transcripts: new Map([["bafytext", transcript]]), translations },
    here,
    undefined,
    extraTrs,
    city,
  );
  expect(tapes.get("did:zu:ada~t1")?.segs.map((s) => s.text)).toEqual(["大家好", "City gap fill", "Author patch"]);
  expect(tapes.get(`${city}~venue-take-1`)?.segs.map((s) => s.text)).toEqual(["Fresh venue patch"]);
});
