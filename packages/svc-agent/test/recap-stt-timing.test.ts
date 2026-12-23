import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CityServiceHub, SONIOX_ASYNC_MODEL } from "@pol/svc-kit";
import { expect, onTestFinished, test } from "vitest";
import { transcribeHostAudio } from "../src/deck-audio.ts";
import { SAMPLE_M4A } from "./fixtures/event-media.ts";

const audio = { jobId: "lecture", cid: "selected", mime: "audio/mp4", readBlob: () => SAMPLE_M4A, requireTiming: true };

function service(provider: "openai" | "groq" | "soniox", model: string, reply: unknown, fallback = false, cancel?: AbortController) {
  const root = mkdtempSync(join(tmpdir(), "pol-speech-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const calls: string[] = [];
  const hub = new CityServiceHub({
    root,
    city: "did:zu:cccccccccccccccccccccccc",
    env: { [`${provider.toUpperCase()}_API_KEY`]: "fixture", ...(fallback ? { GROQ_API_KEY: "fixture" } : {}) },
    fetcher: async (input, init) => {
      const url = new URL(String(input));
      calls.push(`${init?.method ?? "GET"} ${url.host}${url.pathname}`);
      if (init?.method === "DELETE") return Response.json({});
      cancel?.abort();
      if (url.pathname === "/v1/files") return Response.json({ id: "clip" });
      if (url.pathname === "/v1/transcriptions") return Response.json({ id: "job" });
      if (url.pathname === "/v1/transcriptions/job") return Response.json({ status: "completed" });
      return Response.json(reply);
    },
  });
  hub.saveRoutes({ ...hub.routes(), stt: { provider, model } });
  return { hub, calls };
}

test("a text-only Whisper answer is not a recording timeline, while ordinary transcription still accepts it", async () => {
  const { hub, calls } = service("groq", "whisper-large-v3-turbo", { text: "Only a plain sentence." });
  await expect(transcribeHostAudio({ ...audio, hub })).rejects.toThrow(/timestamp/);
  expect(calls).toHaveLength(1);
  expect((await transcribeHostAudio({ ...audio, hub, requireTiming: false })).segments[0]?.text).toBe("Only a plain sentence.");
});

test.each([
  { end: 2 },
  { start: 1 },
  { start: null, end: 2 },
  { start: "1", end: 2 },
  { start: -1, end: 2 },
  { start: 1, end: 1 },
  { start: 4, end: 3 },
  { start: 1, end: 1.0001 },
])("Whisper must supply a valid interval before normalization (%j)", async (timing) => {
  const { hub } = service("groq", "whisper-large-v3-turbo", {
    segments: [
      { text: "Good", start: 0, end: 1 },
      { text: "Unknown", ...timing },
    ],
  });
  await expect(transcribeHostAudio({ ...audio, hub })).rejects.toThrow(/timestamp/);
});

test.each([{ end_ms: 2000 }, { start_ms: 1000 }, { start_ms: -10, end_ms: 20 }, { start_ms: 1000, end_ms: 999 }])(
  "Soniox cannot recover a missing token time by grouping with adjacent speech (%j)",
  async (timing) => {
    const { hub, calls } = service("soniox", SONIOX_ASYNC_MODEL, {
      tokens: [
        { text: "One ", start_ms: 0, end_ms: 500 },
        { text: "two", ...timing },
      ],
    });
    await expect(transcribeHostAudio({ ...audio, hub })).rejects.toThrow(/timestamp/);
    expect(calls.slice(-2)).toEqual(["DELETE api.soniox.com/v1/transcriptions/job", "DELETE api.soniox.com/v1/files/clip"]);
  },
);

test("Soniox requires spoken tokens, accepts zero-duration subwords, allows silent clips, and ignores translations", async () => {
  const missing = service("soniox", SONIOX_ASYNC_MODEL, { text: "No timing." });
  await expect(transcribeHostAudio({ ...audio, hub: missing.hub })).rejects.toThrow(/timestamp/);
  const silent = service("soniox", SONIOX_ASYNC_MODEL, { tokens: [] });
  await expect(transcribeHostAudio({ ...audio, hub: silent.hub })).resolves.toMatchObject({
    durationMs: 0,
    text: "",
    segments: [],
  });
  const silentWhisper = service("groq", "whisper-large-v3-turbo", { text: "", segments: [] });
  await expect(transcribeHostAudio({ ...audio, hub: silentWhisper.hub })).resolves.toMatchObject({
    durationMs: 0,
    text: "",
    segments: [],
  });
  const { hub } = service("soniox", SONIOX_ASYNC_MODEL, {
    tokens: [
      { text: "Wait", start_ms: 100, end_ms: 220 },
      { text: " now", start_ms: 220, end_ms: 220 },
      { text: ".", start_ms: 220, end_ms: 220 },
      { text: "Translation", translation_status: "translation" },
    ],
  });
  expect((await transcribeHostAudio({ ...audio, hub })).segments).toMatchObject([{ text: "Wait now.", startMs: 100 }]);
});

test("the configured OpenAI Whisper path preserves short timed speech", async () => {
  const { hub, calls } = service("openai", "whisper-1", { segments: [{ text: "Yes", start: 0.2, end: 0.31 }] });
  expect((await transcribeHostAudio({ ...audio, hub })).segments).toMatchObject([{ text: "Yes", startMs: 200, endMs: 310 }]);
  expect(calls).toHaveLength(1);
});

test("the untimed route is skipped before upload and a capable fallback can run", async () => {
  const { hub, calls } = service("openai", "gpt-4o-mini-transcribe", { segments: [{ text: "Yes", start: 0, end: 1 }] }, true);
  expect((await transcribeHostAudio({ ...audio, hub })).source).toBe("groq");
  expect(calls).toEqual(["POST api.groq.com/openai/v1/audio/transcriptions"]);
});

test("strict requests reject supplied text, subtitles and disguised text before upload", async () => {
  const { hub, calls } = service("groq", "whisper-large-v3-turbo", { segments: [{ text: "Yes", start: 0, end: 1 }] });
  await expect(transcribeHostAudio({ ...audio, hub, transcriptText: "No audio." })).rejects.toThrow(/audio/);
  for (const mime of ["text/plain", "application/json", "audio/mp4"]) {
    await expect(transcribeHostAudio({ ...audio, hub, mime, readBlob: () => new TextEncoder().encode("No audio.") })).rejects.toThrow(
      /audio/,
    );
  }
  expect(calls).toEqual([]);
});

test("a pre-cancelled recording does not read a blob or call recognition", async () => {
  const { hub, calls } = service("groq", "whisper-large-v3-turbo", {});
  let reads = 0;
  await expect(
    transcribeHostAudio({
      ...audio,
      hub,
      signal: AbortSignal.abort(),
      readBlob: () => {
        reads++;
        return SAMPLE_M4A;
      },
    }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(reads).toBe(0);
  expect(calls).toEqual([]);
});

test("cancellation while obtaining audio cannot dispatch the custom recognizer", async () => {
  const controller = new AbortController();
  let calls = 0;
  await expect(
    transcribeHostAudio({
      ...audio,
      signal: controller.signal,
      readBlob: () => {
        controller.abort();
        return SAMPLE_M4A;
      },
      transcribeAudio: async () => {
        calls++;
        return { segments: [] };
      },
    }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(calls).toBe(0);
});

test("a cancelled provider cannot dispatch another billable fallback", async () => {
  const controller = new AbortController();
  const { hub, calls } = service("openai", "whisper-1", {}, true, controller);
  await expect(transcribeHostAudio({ ...audio, hub, signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  expect(calls).toEqual(["POST api.openai.com/v1/audio/transcriptions"]);
});

test("cancelling during a Soniox upload cleans the file without creating a transcription", async () => {
  const controller = new AbortController();
  const { hub, calls } = service("soniox", SONIOX_ASYNC_MODEL, {}, false, controller);
  await expect(transcribeHostAudio({ ...audio, hub, signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  expect(calls).toEqual(["POST api.soniox.com/v1/files", "DELETE api.soniox.com/v1/files/clip"]);
});
