import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { HostAttachmentStore } from "../src/deck-audio.ts";
import { checkSlide, inputTransfer, prepareRecapDeck, transferTimeout } from "../src/recap-deck.ts";

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const original = new Uint8Array([1, 2, 3]);
const image = new Uint8Array([4, 5, 6]);
const path = "work/deck/slide-001.png";
const files = new HostAttachmentStore();
files.stageFiles("talk", [
  { path: "inputs/session.json", bytes: new TextEncoder().encode(JSON.stringify({ deckPath: "/workspace/inputs/deck.pdf" })) },
  { path: "inputs/deck.pdf", bytes: original },
]);
const run = (source: string) =>
  prepareRecapDeck(
    {
      async exec(req) {
        expect(req.allowNet).toBe(false);
        expect(req.sessionId).toBe("talk");
        return { exitCode: 0, stderr: "", stdout: JSON.stringify({ source, pages: [{ digest: hash(image), text: "Slide one" }] }) };
      },
    },
    "talk",
    files,
    new AbortController().signal,
    1000,
  );

test("workspace transfers count actual checkpoint bytes up to the shared ten-minute limit", () => {
  expect(transferTimeout(0, 120_000)).toBe(120_000);
  expect(transferTimeout(131_072, 120_000)).toBe(121_000);
  expect(transferTimeout(131_073, 120_000)).toBe(122_000);
  expect(transferTimeout(42_063_316, 120_000)).toBe(441_000);
  expect(transferTimeout(45_661_576, 120_000)).toBe(469_000);
  expect(transferTimeout(80 * 1024 * 1024, 120_000)).toBe(600_000);
  expect(transferTimeout(45_661_576, 580_000)).toBe(600_000);
  expect(transferTimeout(45_661_576, 720_000)).toBe(600_000);
});

test("the rendered deck must match this job’s original attachment", async () => {
  await expect(run(hash(image))).rejects.toThrow(/do not match/);
});

test("a review image must match the verified first page and its own independent digest", async () => {
  const jpeg = Buffer.from([255, 216, 255, 222, 255, 217]);
  const preview = { original: hash(image), digest: hash(jpeg), jpeg: jpeg.toString("base64") };
  const read = (titlePage = preview, vision = true, text = "") =>
    prepareRecapDeck(
      {
        async exec(req) {
          expect(req.allowNet).toBe(false);
          expect(req.maxOutputBytes).toBe(2_000_000);
          const stdout = JSON.stringify({ source: hash(original), pages: [{ digest: hash(image), text }], titlePage });
          return { exitCode: 0, stderr: "", stdout };
        },
      },
      "talk",
      files,
      new AbortController().signal,
      1000,
      vision,
    );
  const deck = await read();
  expect(deck.titlePage).toEqual(jpeg);
  expect(checkSlide(deck, path, image)).toBe(1);
  expect(() => checkSlide(deck, path, jpeg)).toThrow(/unchanged PNG/);
  expect((await read({ ...preview, original: hash(original) })).titlePage).toBeUndefined();
  expect((await read({ ...preview, digest: preview.original })).titlePage).toBeUndefined();
  expect((await read({ ...preview, jpeg: Buffer.from("different").toString("base64") })).titlePage).toBeUndefined();
  expect((await read(preview, false)).titlePage).toBeUndefined();
  expect((await read(preview, true, "Readable title and speaker")).titlePage).toBeUndefined();
});

test("a changed, swapped or unverified slide is rejected before promotion", async () => {
  const deck = await run(hash(original));
  expect(checkSlide(deck, path, image)).toBe(1);
  expect(() => checkSlide(deck, path, original)).toThrow(/unchanged PNG/);
  expect(() => checkSlide(deck, "work/deck/slide-002.png", image)).toThrow(/unchanged PNG/);
  expect(() => checkSlide(deck, "work/deck/replacement.png", image)).toThrow(/unchanged PNG/);
  expect(() => checkSlide(undefined, path, image)).toThrow(/unchanged PNG/);
});

test("a Recap transfer includes the deck and every staged photo in one bounded timeout", () => {
  const deck = { path: "inputs/deck.pdf", bytes: new Uint8Array(3_546_892) };
  const photos = Array.from({ length: 26 }, (_, i) => ({
    path: `inputs/visual-${i + 1}.jpg`,
    bytes: new Uint8Array(i === 25 ? 131_424 : 144_000),
  }));
  const batch = [deck, ...photos];
  expect(inputTransfer(batch, 120_000, true).timeoutMs).toBe(176_000);
  expect(inputTransfer(photos, 120_000, true).timeoutMs).toBe(149_000);
  expect(inputTransfer(batch, 580_000, true).timeoutMs).toBe(600_000);
  expect(inputTransfer(batch, 720_000, true).timeoutMs).toBe(600_000);
  const memory = { path: ".pol/MEMORY.md", bytes: original };
  const retry = inputTransfer([memory, ...batch], 120_000, true);
  expect(retry.files[0]).toBe(memory);
  expect(retry.files.slice(1).every((file) => file.reuseIfUnchanged)).toBe(true);
  const scoped = inputTransfer([{ ...deck, path: "bots/.task-ag_1234567890abcdef/inputs/deck.pdf" }, memory], 120_000, true);
  expect(scoped.files[0]?.reuseIfUnchanged).toBe(true);
  expect(scoped.files[1]).toBe(memory);
  const normal = inputTransfer(batch, 120_000, false);
  expect(normal.files).toBe(batch);
  expect(normal.timeoutMs).toBe(120_000);
});
