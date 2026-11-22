// The recordings drawn at one reading are kept for the next (fold.ts TapeMemo): a take whose record and files are
// the same is handed out as the object drawn before, so the archive's `kept` does not compare its sentences again;
// one whose transcript has come since is drawn anew.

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
  // Without a memo every reading draws its own.
  expect(tapesOf(read, here).get("did:zu:ada~t1")).not.toBe(tapesOf(read, here).get("did:zu:ada~t1"));
});
