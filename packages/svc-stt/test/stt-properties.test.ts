import { SvcFailure } from "@pol/host";
import { KeyState, memoryQuota, type Who } from "@pol/svc-kit";
import { type Audio, audioOf, Config, type HeldAudio, multipartFile, sttMeter, sttProvider, type Transcriber } from "@pol/svc-stt";
import { Cid, RAW } from "@pol/zu";
import fc from "fast-check";
import { expect, test } from "vitest";

const CITY = "did:zu:cccccccccccccccccccccccc";
const PEOPLE = ["did:zu:aaaaaaaaaaaaaaaaaaaaaaaa", "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb", "did:zu:dddddddddddddddddddddddd"] as const;
const MAX = 64;
const RUNNING = 2;

const config = (over: Record<string, unknown>): Config => {
  const read = Config["~standard"].validate(over);
  if ("issues" in read && read.issues) throw new Error(String(read.issues[0]?.message));
  return (read as { value: Config }).value;
};
const is = (asker: string | undefined, who: Who): boolean => who === "anyone" || (asker !== undefined && who === "resident");

type Step = { readonly start: number; readonly size: number; readonly held: boolean } | { readonly finish: number };
const stepArb: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ start: fc.integer({ min: 0, max: PEOPLE.length - 1 }), size: fc.integer({ min: 0, max: MAX + 8 }), held: fc.boolean() }),
  fc.record({ finish: fc.nat(4) }),
);

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

test("a start that is busy or used up is said before the recording is opened, one opened is closed exactly once whether it is sent or turned down, and no one runs two at once nor the service more than it may (fix fd4fbdae2)", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(stepArb, { minLength: 1, maxLength: 14 }), async (steps) => {
      const closes = new Map<number, number>();
      let opened = 0;
      const waiting: (() => void)[] = [];
      const transcriber: Transcriber = {
        provider: "Fake",
        model: "fake-stt",
        transcribe: () =>
          new Promise((done) => {
            waiting.push(() => done([{ text: "好", start: 0, end: 10 }]));
          }),
      };
      const sizes = new Map<string, number>();
      const c = config({ maxBytes: MAX, running: RUNNING, secondsPerDay: 2, citySecondsPerDay: 4 });
      const p = sttProvider({
        config: c,
        meter: memoryQuota().register(sttMeter(c)).meter,
        keys: new KeyState("snx-test"),
        transcriber,
        is,
        open: async (cid) => {
          const size = sizes.get(cid.toString());
          if (size === undefined) return undefined;
          const id = opened++;
          closes.set(id, 0);
          const audio: HeldAudio = {
            size,
            stream: () => audioOf(new Uint8Array(size)).stream(),
            close: async () => {
              closes.set(id, (closes.get(id) ?? 0) + 1);
            },
          };
          return audio;
        },
      });
      let n = 0;
      for (const step of steps) {
        if ("finish" in step) {
          const at = step.finish % Math.max(1, waiting.length);
          waiting.splice(at, 1)[0]?.();
          await flush();
          continue;
        }
        const asker = PEOPLE[step.start] ?? "";
        const bytes = new TextEncoder().encode(`recording ${n++}`);
        const ref = Cid.of(RAW, bytes);
        if (step.held) sizes.set(ref.toString(), step.size);
        const before = opened;
        const said = await p.call("start", { ref }, { asker, to: CITY }).then(
          () => "ok",
          (err: unknown) => (err instanceof SvcFailure ? err.word : String(err)),
        );
        if (said === "busy" || said === "full") expect(opened).toBe(before);
        if (said === "ok") expect(step.held && step.size > 0 && step.size <= MAX).toBe(true);
        if (step.held && step.size > MAX && said !== "busy" && said !== "full") expect(said).toBe("big");
        expect(waiting.length).toBeLessThanOrEqual(RUNNING);
      }
      for (const done of waiting.splice(0)) done();
      await p.idle();
      expect([...closes.values()].every((count) => count === 1)).toBe(true);
    }),
    { numRuns: 150 },
  );
});

const chunksArb = fc.array(fc.uint8Array({ maxLength: 40 }), { maxLength: 6 });
const mimeArb = fc.oneof(
  fc.constantFrom("audio/wav", "audio/webm;codecs=opus", "", "audio/x-m4a", "text/plain\r\nX: y"),
  fc.string({ maxLength: 16 }),
);

test("a recording sent as a multipart form arrives byte for byte between one head and one closing line, the length said beforehand is the length sent, and a media type a header cannot carry goes as bytes (fix fd4fbdae2)", async () => {
  await fc.assert(
    fc.asyncProperty(chunksArb, mimeArb, async (chunks, mime) => {
      const whole = Uint8Array.from(chunks.flatMap((chunk) => [...chunk]));
      const audio: Audio = {
        size: whole.length,
        stream: () =>
          new ReadableStream<Uint8Array>({
            start(c) {
              for (const chunk of chunks) c.enqueue(chunk);
              c.close();
            },
          }),
      };
      const form = multipartFile(audio, mime);
      const sent = new Uint8Array(await new Response(form.body).arrayBuffer());
      expect(sent.length).toBe(form.length);
      const boundary = /boundary=(.+)$/.exec(form.type)?.[1] ?? "";
      const text = new TextDecoder("latin1").decode(sent);
      const head = text.indexOf("\r\n\r\n") + 4;
      const tail = `\r\n--${boundary}--\r\n`;
      expect(text.startsWith(`--${boundary}\r\n`)).toBe(true);
      expect(text.endsWith(tail)).toBe(true);
      expect([...sent.subarray(head, sent.length - tail.length)]).toEqual([...whole]);
      const said = /Content-Type: (.*)\r\n\r\n/.exec(text.slice(0, head))?.[1];
      expect(said).toBe(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(mime) ? mime : "application/octet-stream");
    }),
    { numRuns: 150 },
  );
});
