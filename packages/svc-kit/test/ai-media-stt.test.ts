import { expect, test } from "vitest";
import {
  audioExtOf,
  detectAudioMime,
  multipartAudio,
  ProviderError,
  SONIOX_ASYNC_MODEL,
  transcribeSoniox,
  transcribeSpeech,
  transcribeWhisper,
} from "../src/index.ts";

const WAV_HEAD = new TextEncoder().encode("RIFF\x10\x00\x00\x00WAVEfmt ");

test("detectAudioMime, audioExtOf, and multipartAudio sanitize headers and stream exact lengths", async () => {
  expect(detectAudioMime(WAV_HEAD)).toBe("audio/wav");
  expect(detectAudioMime(new Uint8Array([0x4f, 0x67, 0x67, 0x53]))).toBe("audio/ogg");
  expect(detectAudioMime(new Uint8Array([0x66, 0x4c, 0x61, 0x43]))).toBe("audio/flac");
  expect(detectAudioMime(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]))).toBe("audio/webm");
  expect(detectAudioMime(new Uint8Array([0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70]))).toBe("audio/mp4");
  expect(detectAudioMime(new Uint8Array([0xff, 0xf1]), "clip.aac")).toBe("audio/aac");
  expect(detectAudioMime(new Uint8Array([0xff, 0xfb]), "clip.mp3")).toBe("audio/mpeg");
  expect(audioExtOf("audio/mpeg")).toBe("mp3");
  expect(audioExtOf("audio/mp4", "talk.m4a")).toBe("m4a");
  expect(audioExtOf("application/octet-stream")).toBe("webm");

  const payload = new Uint8Array([1, 2, 3, 4, 5, 6]);
  const form = multipartAudio(payload, "audio/wav\r\nX-Inject: 1", {
    fileName: 'bad"\r\nname.wav',
    fields: { "model\r\nx": "whisper-1", prompt: "Zuzalu keynote" },
  });
  const wire = new Uint8Array(await new Response(form.body).arrayBuffer());
  expect(wire.byteLength).toBe(form.length);
  const parsed = await new Response(wire, { headers: { "content-type": form.type } }).formData();
  const file = parsed.get("file");
  expect(file).toBeInstanceOf(File);
  expect((file as File).type).toBe("application/octet-stream");
  expect((file as File).name).toBe("bad___name.wav");
  expect(new Uint8Array(await (file as File).arrayBuffer())).toEqual(payload);
  expect(parsed.get("model__x")).toBe("whisper-1");
  expect(parsed.get("prompt")).toBe("Zuzalu keynote");
});

test("transcribeWhisper extracts timed segments, language field, and reports billing payload", async () => {
  const seen: { fmt: string; lang: string | null; fileName: string }[] = [];
  const reported: [unknown, string | null | undefined][] = [];
  const fetcher: typeof fetch = async (_input, init) => {
    const headers = new Headers(init?.headers);
    const raw = new Uint8Array(await new Response(init?.body as BodyInit).arrayBuffer());
    const form = await new Response(raw, { headers: { "content-type": headers.get("content-type") ?? "" } }).formData();
    const file = form.get("file") as File;
    seen.push({
      fmt: String(form.get("response_format") ?? ""),
      lang: form.get("language") === null ? null : String(form.get("language")),
      fileName: file.name,
    });
    return new Response(
      JSON.stringify({
        duration: 2.4,
        usage: { cost_usd: 0.00012 },
        segments: [
          { text: "Hello ", start: 0.2, end: 1.0 },
          { text: "Zuzalu.", start: 1.0, end: 2.4 },
        ],
      }),
      { status: 200, headers: { "x-request-id": "req_w_1" } },
    );
  };

  const out = await transcribeWhisper({
    provider: "Groq",
    model: "whisper-large-v3-turbo",
    key: "gsk-key",
    audio: WAV_HEAD,
    mime: "audio/wav",
    langs: ["en"],
    requireTiming: true,
    fetcher,
    report: (answer, requestId) => reported.push([answer, requestId]),
  });

  expect(seen).toEqual([{ fmt: "verbose_json", lang: "en", fileName: "recording.wav" }]);
  expect(reported).toEqual([
    [
      {
        duration: 2.4,
        usage: { cost_usd: 0.00012 },
        segments: [
          { text: "Hello ", start: 0.2, end: 1.0 },
          { text: "Zuzalu.", start: 1.0, end: 2.4 },
        ],
      },
      "req_w_1",
    ],
  ]);
  expect(out).toEqual({
    text: "Hello Zuzalu.",
    tokens: [
      { text: "Hello ", start: 200, end: 1000 },
      { text: "Zuzalu.", start: 1000, end: 2400 },
    ],
    segments: [
      { text: "Hello", startMs: 200, endMs: 1000, timed: true },
      { text: "Zuzalu.", startMs: 1000, endMs: 2400, timed: true },
    ],
  });
});

test("transcribeSoniox cleans up uploaded file and job across failure, timeout, and mid-poll abort", async () => {
  const deleted: string[] = [];
  const abortController = new AbortController();
  let mode: "fail" | "timeout" | "abort" = "fail";

  const fetcher: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    const method = init?.method ?? "GET";
    if (method === "DELETE") {
      expect(init?.signal?.aborted).not.toBe(true);
      deleted.push(path);
      return new Response(null, { status: 204 });
    }
    if (path === "/v1/files") return Response.json({ id: "file_1" });
    if (path === "/v1/transcriptions" && method === "POST") return Response.json({ id: "job_1" });
    if (path === "/v1/transcriptions/job_1") {
      if (mode === "fail") return Response.json({ status: "failed", error_message: "bad audio", usage: { cost_usd: 0.00001 } });
      if (mode === "abort") setTimeout(() => abortController.abort(), 5);
      return Response.json({ status: "processing" });
    }
    return Response.json({});
  };

  const reported: unknown[] = [];
  await expect(
    transcribeSoniox({
      model: SONIOX_ASYNC_MODEL,
      key: "sx-key",
      audio: WAV_HEAD,
      mime: "audio/wav",
      fetcher,
      report: (ans) => reported.push(ans),
    }),
  ).rejects.toMatchObject({ name: "ProviderError", status: 502, said: "bad audio" });
  expect(reported).toHaveLength(2);
  expect(deleted.splice(0)).toEqual(["/v1/transcriptions/job_1", "/v1/files/file_1"]);

  mode = "timeout";
  await expect(
    transcribeSoniox({
      model: SONIOX_ASYNC_MODEL,
      key: "sx-key",
      audio: WAV_HEAD,
      mime: "audio/wav",
      waitMs: 1,
      pollMs: 10,
      fetcher,
    }),
  ).rejects.toEqual(new ProviderError("Soniox", 504, "the transcription took too long"));
  expect(deleted.splice(0)).toEqual(["/v1/transcriptions/job_1", "/v1/files/file_1"]);

  mode = "abort";
  await expect(
    transcribeSpeech({
      target: { provider: "soniox", model: SONIOX_ASYNC_MODEL },
      key: "sx-key",
      audio: WAV_HEAD,
      mime: "audio/wav",
      pollMs: 5_000,
      signal: abortController.signal,
      fetcher,
    }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(deleted.splice(0)).toEqual(["/v1/transcriptions/job_1", "/v1/files/file_1"]);
});

test("silent recordings return empty results without error and Soniox accepts zero-duration subword timings", async () => {
  const whisperSilent = await transcribeWhisper({
    provider: "Groq",
    model: "whisper-large-v3-turbo",
    key: "gsk-key",
    audio: WAV_HEAD,
    mime: "audio/wav",
    requireTiming: true,
    fetcher: async () => Response.json({ text: "   ", segments: [] }),
  });
  expect(whisperSilent).toEqual({ text: "", tokens: [], segments: [] });

  let sonioxReply: unknown = { tokens: [] };
  const sonioxFetcher: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if ((init?.method ?? "GET") === "DELETE") return new Response(null, { status: 204 });
    if (path === "/v1/files") return Response.json({ id: "f1" });
    if (path === "/v1/transcriptions") return Response.json({ id: "j1" });
    if (path === "/v1/transcriptions/j1") return Response.json({ status: "completed" });
    return Response.json(sonioxReply);
  };

  const sonioxSilent = await transcribeSoniox({
    model: SONIOX_ASYNC_MODEL,
    key: "sx-key",
    audio: WAV_HEAD,
    mime: "audio/wav",
    requireTiming: true,
    fetcher: sonioxFetcher,
  });
  expect(sonioxSilent).toEqual({ text: "", tokens: [], segments: [] });

  sonioxReply = {
    tokens: [
      { text: "发", start_ms: 500, end_ms: 500, speaker: "1" },
      { text: "酵", start_ms: 500, end_ms: 680, speaker: "1" },
    ],
  };
  const sonioxSubwords = await transcribeSoniox({
    model: SONIOX_ASYNC_MODEL,
    key: "sx-key",
    audio: WAV_HEAD,
    mime: "audio/wav",
    requireTiming: true,
    fetcher: sonioxFetcher,
  });
  expect(sonioxSubwords).toEqual({
    text: "发酵",
    tokens: [
      { text: "发", start: 500, end: 500, speaker: "1" },
      { text: "酵", start: 500, end: 680, speaker: "1" },
    ],
    segments: [],
  });
});
