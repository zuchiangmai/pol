import { ARCHIVE_RECORD_TEXT_LIMIT, Materials } from "@pol/app-kit";
import { bodyCid, encode, randomSecretKey, secretKeySigner } from "@pol/zu";
import { expect, test } from "vitest";
import { convert } from "../src/convert.ts";
import { collect, withheld } from "../src/corpus.ts";
import { asBody, standIn } from "../src/records.ts";
import { type Entry, fingerprint, identityOf, signV3 } from "../src/v02.ts";

const city = "c".repeat(64);
const cityDid = "did:zu:cccccccccccccccccccccccc";

test.each([
  ["转录（中文原文）· Reading Group", `开始环节\n${"原文".repeat(13_500)}完整结尾`, "transcript"],
  ["转录 · Reading Group", `Transcript, ${"a".repeat(19_986)}🌱${"b".repeat(46_900)} final line`, "transcript"],
  ["报名提问 · Reading Group", "Questions from participants", "questions"],
  ["How to transcribe a meeting", "Just a regular text item", "text"],
])("converts %s with a stable key and the entire signed body", async (title, text, kind) => {
  const signer = secretKeySigner(randomSecretKey());
  const key = `did:key:${signer.pub}`;
  const author = identityOf(key);
  const entry: Entry = {
    v: 3,
    type: "arc/block",
    by: author,
    key,
    deps: [],
    links: [],
    at: 1_760_000_000_000,
    body: { kind: "text", title, body: text },
  };
  const id = fingerprint(entry);
  const corpus = collect([{ tag: `polis:${city.slice(0, 16)}`, raw: JSON.stringify(await signV3(signer, entry)) }]);
  expect(corpus.refused).toEqual([]);
  const ctx = { city, cityDid, successor: standIn, withheld: withheld(corpus) };
  const read = convert(corpus, { ...ctx, reading: true }).done.find((r) => r.type === "arc/item");
  const own = convert(corpus, { ...ctx, successor: () => "did:zu:person" }, author).done.find((r) => r.type === "arc/item");
  if (!read || !own) throw new Error("Missing conversion");
  for (const row of [read, own]) {
    expect(row.key).toBe(`v02-${id}`);
    expect(row.body.kind).toBe(kind);
    expect(row.body.text).toEqual(text);
    expect(row.body.v02).toEqual({ id, at: entry.at });
    expect(Materials.fits(row.body)).toBe(true);
  }
  expect(bodyCid(asBody(read))).toEqual(bodyCid(asBody(own)));
});

test("truncates titles and names without splitting UTF-16 surrogate pairs so DRISL encoding succeeds", async () => {
  const signer = secretKeySigner(randomSecretKey());
  const key = `did:key:${signer.pub}`;
  const author = identityOf(key);
  const boundaryTitle = `${"T".repeat(118)}🌱ExtraTitleChars`;
  const entry: Entry = {
    v: 3,
    type: "arc/block",
    by: author,
    key,
    deps: [],
    links: [],
    at: 1_760_000_000_000,
    body: { kind: "text", title: boundaryTitle, body: "Valid body", sharer: { who: `${"S".repeat(39)}🌱Extra` } },
  };
  const corpus = collect([{ tag: `polis:${city.slice(0, 16)}`, raw: JSON.stringify(await signV3(signer, entry)) }]);
  const plan = convert(corpus, { city, cityDid, successor: standIn, withheld: withheld(corpus), reading: true });
  const converted = plan.done.find((r) => r.key === `v02-${fingerprint(entry)}`);
  expect(converted).toBeDefined();
  if (!converted) throw new Error("Missing converted block");
  expect(Materials.fits(converted.body)).toBe(true);
  expect(() => encode(asBody(converted))).not.toThrow();
  expect(converted.body.title).toBe(`${"T".repeat(118)}…`);
  expect((converted.body.sharer as { who?: string } | undefined)?.who).toBe("S".repeat(39));
});

test("caps converted arc/item text bodies at ARCHIVE_RECORD_TEXT_LIMIT without splitting surrogates", async () => {
  const signer = secretKeySigner(randomSecretKey());
  const key = `did:key:${signer.pub}`;
  const author = identityOf(key);
  const oversizeBody = `${"x".repeat(ARCHIVE_RECORD_TEXT_LIMIT - 2)}🌱overflow`;
  const entry: Entry = {
    v: 3,
    type: "arc/block",
    by: author,
    key,
    deps: [],
    links: [],
    at: 1_760_000_001_000,
    body: { kind: "text", title: "转录 · Oversize Transcript", body: oversizeBody },
  };
  const corpus = collect([{ tag: `polis:${city.slice(0, 16)}`, raw: JSON.stringify(await signV3(signer, entry)) }]);
  const plan = convert(corpus, { city, cityDid, successor: standIn, withheld: withheld(corpus), reading: true });
  const converted = plan.done.find((r) => r.key === `v02-${fingerprint(entry)}`);
  expect(converted).toBeDefined();
  if (!converted) throw new Error("Missing converted oversize block");
  expect(Materials.fits(converted.body)).toBe(true);
  expect(() => encode(asBody(converted))).not.toThrow();
  expect((converted.body.text as string).length).toBeLessThanOrEqual(ARCHIVE_RECORD_TEXT_LIMIT);
  expect((converted.body.v02 as { cut?: string[] }).cut).toContain("body");
});
