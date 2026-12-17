import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { HostAttachmentStore } from "../src/deck-audio.ts";
import { checkSlide, prepareRecapDeck } from "../src/recap-deck.ts";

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

test("the rendered deck must match this job’s original attachment", async () => {
  await expect(run(hash(image))).rejects.toThrow(/do not match/);
});

test("a changed, swapped or unverified slide is rejected before promotion", async () => {
  const deck = await run(hash(original));
  expect(checkSlide(deck, path, image)).toBe(1);
  expect(() => checkSlide(deck, path, original)).toThrow(/unchanged PNG/);
  expect(() => checkSlide(deck, "work/deck/slide-002.png", image)).toThrow(/unchanged PNG/);
  expect(() => checkSlide(deck, "work/deck/replacement.png", image)).toThrow(/unchanged PNG/);
  expect(() => checkSlide(undefined, path, image)).toThrow(/unchanged PNG/);
});
