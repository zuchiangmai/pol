// stt: start and get with a fake transcriber, Soniox's calls with a fake
// fetch, the limits, and who may ask for a job. No call leaves this process.

import { Cid, DRISL, RAW } from "@pol/zu";
import { expect, test } from "vitest";
import { Config, type SttOptions, soniox, sttProvider, type Token, type Transcriber } from "../src/plugins/stt.ts";
import { KeyState, type Who } from "../src/plugins/svc-kit.ts";
import { SvcFailure } from "../src/svc.ts";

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
    read: async (cid) => (cid.equals(held) ? audio : undefined),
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
  expect(await t.transcribe(audio, "audio/wav", ["zh", "en"], "snx-secret")).toEqual([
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
