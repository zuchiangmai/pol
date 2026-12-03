import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SvcFailure } from "@pol/host";
import { CityServiceHub, defaultCityRoutes, KeyState, usageBook, type Who } from "@pol/svc-kit";
import {
  type Audio,
  audioOf,
  Config,
  fileAudio,
  type HeldAudio,
  type SttOptions,
  soniox,
  sttProvider,
  type Token,
  type Transcriber,
  whisper,
} from "@pol/svc-stt";
import { Cid, DRISL, RAW } from "@pol/zu";
import { expect, test } from "vitest";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ANA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BEN = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const COORD = "did:zu:dddddddddddddddddddddddd";

const config = (over: Partial<Config> = {}): Config => {
  const read = Config["~standard"].validate(over);
  if ("issues" in read && read.issues) throw new Error(String(read.issues[0]?.message));
  return (read as { value: Config }).value;
};
const roles: Record<string, Who[]> = { [ANA]: ["resident"], [BEN]: ["resident"], [COORD]: ["resident", "coordinator"] };
const is = (asker: string | undefined, who: Who) => who === "anyone" || (asker !== undefined && (roles[asker] ?? []).includes(who));

const audio = new TextEncoder().encode("RIFF....WAVE");
const held = Cid.of(RAW, audio);
const tokens: Token[] = [
  { text: "大家", start: 0, end: 300, speaker: "1" },
  { text: "好", start: 300, end: 450, speaker: "1" },
];

function fake(gate?: Promise<void>): Transcriber & { seen: { mime: string; langs: readonly string[]; key: string }[] } {
  const seen: { mime: string; langs: readonly string[]; key: string }[] = [];
  return {
    provider: "Fake",
    model: "fake-stt",
    seen,
    async transcribe(_audio, mime, langs, key) {
      seen.push({ mime, langs, key });
      await gate;
      return tokens;
    },
  };
}

function provider(over: Partial<SttOptions> = {}, conf: Partial<Config> = {}) {
  return sttProvider({
    config: config(conf),
    keys: new KeyState("snx-test"),
    transcriber: fake(),
    open: async (cid) => (cid.equals(held) ? audioOf(audio) : undefined),
    is,
    ...over,
  });
}

const words = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof SvcFailure ? e.word : String(e)),
  );

test("a blob the host holds becomes text with times; only the one who started the job may read it", async () => {
  const transcriber = fake();
  const p = provider({ transcriber });
  const { job } = await p.call("start", { ref: held, lang: "zh", mime: "audio/wav" }, { asker: ANA, to: CITY });
  await p.idle();
  expect(await p.call("get", { job: job as string }, { asker: ANA, to: CITY })).toEqual({ done: true, text: "大家好", tokens });
  expect(await words(p.call("get", { job: job as string }, { asker: BEN, to: CITY }))).toBe("gone");
  expect(transcriber.seen).toEqual([{ mime: "audio/wav", langs: ["zh"], key: "snx-test" }]);
});

test("bytes sent along, the city's languages by default; a blob not held is gone; neither is bad", async () => {
  const transcriber = fake();
  const p = provider({ transcriber });
  await p.call("start", { audio }, { asker: ANA, to: CITY });
  expect(transcriber.seen[0]?.langs).toEqual(["zh", "en"]);
  expect(await words(p.call("start", { ref: Cid.of(RAW, new Uint8Array([1])) }, { asker: BEN, to: CITY }))).toBe("gone");
  expect(await words(p.call("start", { ref: Cid.of(DRISL, new Uint8Array([0xa0])) }, { asker: BEN, to: CITY }))).toBe("bad");
  expect(await words(p.call("start", {}, { asker: BEN, to: CITY }))).toBe("bad");
  expect(await words(p.call("get", { job: "nope" }, { asker: BEN, to: CITY }))).toBe("gone");
});

test("limits: size, one running per person, a few in all, a day's allowance", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const p = provider({ transcriber: fake(gate) }, { maxBytes: 100, running: 2, perDay: 1 });
  expect(await words(p.call("start", { audio: new Uint8Array(101) }, { asker: ANA, to: CITY }))).toBe("big");
  expect(await words(p.call("start", { audio }, { asker: ANA, to: CITY }))).toBe("ok");
  expect(await words(p.call("start", { audio }, { asker: ANA, to: CITY }))).toBe("busy");
  expect(await words(p.call("start", { audio }, { asker: BEN, to: CITY }))).toBe("ok");
  expect(await words(p.call("start", { audio }, { asker: COORD, to: CITY }))).toBe("busy");
  release();
  await p.idle();
  expect(await words(p.call("start", { audio }, { asker: ANA, to: CITY }))).toBe("full");
});

test("a provider's failure ends the job with a sentence; without a key only coordinators see the service", async () => {
  const p = provider({
    transcriber: {
      provider: "Fake",
      model: "m",
      transcribe: async () => {
        throw new SvcFailure("busy", "cannot reach Fake");
      },
    },
  });
  const { job } = await p.call("start", { audio }, { asker: ANA, to: CITY });
  await p.idle();
  expect(await p.call("get", { job: job as string }, { asker: ANA, to: CITY })).toEqual({ done: true, failed: "cannot reach Fake" });

  const none = provider({ keys: new KeyState(undefined) });
  expect([none.allows?.(ANA), none.allows?.(COORD)]).toEqual([false, true]);
  expect(await none.call("state", {}, { asker: COORD, to: CITY })).toMatchObject({ key: "missing", provider: "Fake" });
  expect(await words(none.call("start", { audio }, { asker: COORD, to: CITY }))).toBe("busy");
});

test("Soniox: upload, transcribe, wait, read the tokens, delete both; translations left out", async () => {
  const calls: string[] = [];
  const answers: Record<string, unknown[]> = {
    "POST /v1/files": [{ id: "f1" }],
    "POST /v1/transcriptions": [{ id: "t1" }],
    "GET /v1/transcriptions/t1": [{ status: "queued" }, { status: "completed" }],
    "GET /v1/transcriptions/t1/transcript": [
      {
        tokens: [
          { text: "Hi", start_ms: 10, end_ms: 200, speaker: "1" },
          { text: " 你好", start_ms: 10, end_ms: 200, translation_status: "translation" },
          { text: " there", start_ms: 200, end_ms: 400.4 },
        ],
      },
    ],
  };
  let body: Record<string, unknown> = {};
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname;
    const method = init.method ?? "GET";
    calls.push(`${method} ${path}`);
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer snx-secret");
    if (path === "/v1/transcriptions" && method === "POST") body = JSON.parse(String(init.body));
    if (method === "DELETE") return new Response(null, { status: 204 });
    return new Response(JSON.stringify(answers[`${method} ${path}`]?.shift() ?? {}));
  }) as typeof fetch;
  const t = soniox("https://api.soniox.com", "stt-async-v5", { waitMs: 10_000, pollMs: 1, fetcher, sleep: async () => {} });
  expect(await t.transcribe(audioOf(audio), "audio/wav", ["zh", "en"], "snx-secret")).toEqual([
    { text: "Hi", start: 10, end: 200, speaker: "1" },
    { text: " there", start: 200, end: 400 },
  ]);
  expect(body).toEqual({ model: "stt-async-v5", file_id: "f1", language_hints: ["zh", "en"], enable_speaker_diarization: true });
  expect(calls).toEqual([
    "POST /v1/files",
    "POST /v1/transcriptions",
    "GET /v1/transcriptions/t1",
    "GET /v1/transcriptions/t1",
    "GET /v1/transcriptions/t1/transcript",
    "DELETE /v1/transcriptions/t1",
    "DELETE /v1/files/f1",
  ]);
});

function heldBlob(bytes: Uint8Array, size = bytes.length): HeldAudio & { opened: number; read: number; closed: number } {
  const blob = {
    size,
    opened: 0,
    read: 0,
    closed: 0,
    stream() {
      blob.read++;
      return new Blob([bytes.slice()]).stream();
    },
    async close() {
      blob.closed++;
    },
  };
  return blob;
}

test("busy, used up or too large is said before the recording is read; an opened one is closed whatever happens", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const blobs: ReturnType<typeof heldBlob>[] = [];
  const open = async (cid: Cid) => {
    if (!cid.equals(held)) return undefined;
    const b = heldBlob(audio);
    b.opened++;
    blobs.push(b);
    return b;
  };
  const sent: number[] = [];
  const transcriber: Transcriber = {
    provider: "Fake",
    model: "m",
    async transcribe(a: Audio) {
      const bytes = new Uint8Array(await new Response(a.stream()).arrayBuffer());
      sent.push(bytes.length);
      await gate;
      return tokens;
    },
  };
  const p = provider({ transcriber, open }, { perDay: 1 });
  expect(await words(p.call("start", { ref: held }, { asker: ANA, to: CITY }))).toBe("ok");
  expect(await words(p.call("start", { ref: held }, { asker: ANA, to: CITY }))).toBe("busy");
  expect(blobs.length).toBe(1);
  release();
  await p.idle();
  expect(sent).toEqual([audio.length]);
  expect(blobs[0]).toMatchObject({ read: 1, closed: 1 });
  expect(await words(p.call("start", { ref: held }, { asker: ANA, to: CITY }))).toBe("full");
  expect(blobs.length).toBe(1);

  const large = heldBlob(audio, 1_000);
  const big = provider({ transcriber, open: async () => large }, { maxBytes: 100 });
  expect(await words(big.call("start", { ref: held }, { asker: BEN, to: CITY }))).toBe("big");
  expect(large).toMatchObject({ read: 0, closed: 1 });
  expect(await words(provider({ transcriber, open }).call("start", { ref: held }, { asker: BEN, to: CITY }))).toBe("ok");
});

test("a day's allowance holds across a restart of the host", async () => {
  const root = mkdtempSync(join(tmpdir(), "pol-stt-usage-"));
  try {
    let t = Date.UTC(2026, 10, 27, 9);
    const first = usageBook(root, CITY, "stt");
    const before = provider({ usage: first, now: () => t }, { perDay: 1 });
    expect(await words(before.call("start", { audio }, { asker: ANA, to: CITY }))).toBe("ok");
    await before.idle();
    first.close();
    const second = usageBook(root, CITY, "stt");
    const after = provider({ usage: second, now: () => t }, { perDay: 1 });
    expect(await words(after.call("start", { audio }, { asker: ANA, to: CITY }))).toBe("full");
    expect(await words(after.call("start", { audio }, { asker: BEN, to: CITY }))).toBe("ok");
    await after.idle();
    t += 86_400_000;
    expect(await words(after.call("start", { audio }, { asker: ANA, to: CITY }))).toBe("ok");
    await after.idle();
    second.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Soniox gets the recording as a streamed form whose length is told beforehand", async () => {
  let upload: { type: string; length: string; sent: number; file: Uint8Array; name: string; mime: string } | undefined;
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname;
    if (path === "/v1/files" && init.method === "POST") {
      const headers = new Headers(init.headers);
      expect(init.body).toBeInstanceOf(ReadableStream);
      const body = new Uint8Array(await new Response(init.body).arrayBuffer());
      const form = await new Response(body, { headers: { "content-type": headers.get("content-type") ?? "" } }).formData();
      const file = form.get("file") as File;
      upload = {
        type: headers.get("content-type") ?? "",
        length: headers.get("content-length") ?? "",
        sent: body.length,
        file: new Uint8Array(await file.arrayBuffer()),
        name: file.name,
        mime: file.type,
      };
      return new Response(JSON.stringify({ id: "f1" }));
    }
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    if (path === "/v1/transcriptions") return new Response(JSON.stringify({ id: "t1" }));
    if (path === "/v1/transcriptions/t1") return new Response(JSON.stringify({ status: "completed" }));
    return new Response(JSON.stringify({ tokens: [] }));
  }) as typeof fetch;
  const t = soniox("https://api.soniox.com", "stt-async-v5", { waitMs: 10_000, pollMs: 1, fetcher, sleep: async () => {} });
  const bytes = new Uint8Array(20_000).map((_, i) => i % 251);
  await t.transcribe(audioOf(bytes), "audio/webm", ["zh"], "snx-secret");
  expect(upload?.type).toMatch(/^multipart\/form-data; boundary=pol-[0-9a-f]+$/);
  expect(upload?.file).toEqual(bytes);
  expect(upload?.name).toBe("recording");
  expect(upload?.mime).toBe("audio/webm");
  expect(Number(upload?.length)).toBe(upload?.sent);
  await t.transcribe(audioOf(bytes), "audio/wav\r\nX-Evil: 1", ["zh"], "snx-secret");
  expect(upload?.mime).toBe("application/octet-stream");
});

test("a blob file goes out as a stream from the open file, and is closed once", async () => {
  const root = mkdtempSync(join(tmpdir(), "pol-stt-file-"));
  try {
    const bytes = new Uint8Array(3 * 1024 * 1024).map((_, i) => i % 253);
    writeFileSync(join(root, "blob"), bytes);
    const file = await open(join(root, "blob"), "r");
    const a = fileAudio({ size: bytes.length, file });
    expect(a.size).toBe(bytes.length);
    const back = new Uint8Array(await new Response(a.stream()).arrayBuffer());
    expect(Buffer.compare(back, bytes)).toBe(0);
    await a.close();
    await a.close();
    await expect(file.stat()).rejects.toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("whisper transcribes multipart audio for Groq verbose_json and OpenAI json models", async () => {
  const captured: Array<{ url: string; model: string; fmt: string; lang: string | null; fileName: string; bytes: Uint8Array }> = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const raw = new Uint8Array(await new Response(init?.body as BodyInit).arrayBuffer());
    const form = await new Response(raw, { headers: { "content-type": headers.get("content-type") ?? "" } }).formData();
    const file = form.get("file") as File;
    captured.push({
      url,
      model: String(form.get("model") ?? ""),
      fmt: String(form.get("response_format") ?? ""),
      lang: form.get("language") === null ? null : String(form.get("language")),
      fileName: file.name,
      bytes: new Uint8Array(await file.arrayBuffer()),
    });
    if (url.includes("api.groq.com")) {
      return new Response(
        JSON.stringify({
          text: "hello world",
          segments: [
            { text: "hello ", start: 0.1, end: 0.5 },
            { text: "world", start: 0.5, end: 1.2 },
          ],
        }),
      );
    }
    return new Response(JSON.stringify({ text: "你好世界" }));
  }) as typeof fetch;

  const groqDriver = whisper("Groq", "https://api.groq.com/openai/v1", "whisper-large-v3-turbo", { waitMs: 10_000, fetcher });
  const groqTokens = await groqDriver.transcribe(audioOf(audio), "audio/wav", ["zh"], "gsk-secret");
  expect(groqTokens).toEqual([
    { text: "hello ", start: 100, end: 500 },
    { text: "world", start: 500, end: 1200 },
  ]);
  expect(captured[0]).toMatchObject({
    url: "https://api.groq.com/openai/v1/audio/transcriptions",
    model: "whisper-large-v3-turbo",
    fmt: "verbose_json",
    lang: "zh",
    fileName: "recording.wav",
  });
  expect(captured[0]?.bytes).toEqual(audio);

  const openaiDriver = whisper("OpenAI", "https://api.openai.com/v1", "gpt-4o-mini-transcribe", { waitMs: 10_000, fetcher });
  const oaTokens = await openaiDriver.transcribe(audioOf(audio), "audio/mpeg", ["zh", "en"], "sk-secret");
  expect(oaTokens).toEqual([{ text: "你好世界", start: 0, end: 0 }]);
  expect(captured[1]).toMatchObject({
    url: "https://api.openai.com/v1/audio/transcriptions",
    model: "gpt-4o-mini-transcribe",
    fmt: "json",
    lang: null,
    fileName: "recording.mp3",
  });
});

test("sttProvider accepts hub-routed Groq Whisper keys when no Soniox key is configured", async () => {
  const root = mkdtempSync(join(tmpdir(), "pol-stt-hub-"));
  try {
    const hub = new CityServiceHub({ root, city: CITY, env: { GROQ_API_KEY: "gsk-city-key" } });
    hub.saveRoutes({ ...defaultCityRoutes(), stt: { provider: "groq", model: "whisper-large-v3-turbo" } });
    const transcriber = fake();
    const p = provider({ keys: new KeyState(undefined), hub, transcriber });
    expect(p.allows?.(ANA)).toBe(true);
    const { job } = await p.call("start", { audio, mime: "audio/webm" }, { asker: ANA, to: CITY });
    await p.idle();
    const got = await p.call("get", { job: job as string }, { asker: ANA, to: CITY });
    expect(got).toMatchObject({ done: true, text: "大家好" });
    expect(transcriber.seen[0]?.key).toBe("gsk-city-key");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
