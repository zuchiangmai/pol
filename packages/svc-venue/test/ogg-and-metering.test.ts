import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TakePart } from "@pol/app-kit/kinds";
import { Storage } from "@pol/host";
import { KeyState } from "@pol/svc-kit";
import { oggOpusDurationSeconds, Config as ZutalkConfig, zutalkProvider } from "@pol/svc-zutalk";
import { Cid, RAW } from "@pol/zu";
import { afterEach, describe, expect, test } from "vitest";
import {
  concatOggOpusParts,
  makeSyntheticOpusPacket,
  muxOggOpus,
  OPUS_PACKET_20MS_SAMPLES,
  oggCrc32,
  opusPacketSamples48k,
  parseOggOpusStream,
  parseOggPages,
  sliceOggOpusBytes,
  slicePartsForWindow,
  VENUE_PREROLL_PACKETS,
  VENUE_PREROLL_SAMPLES,
} from "../src/index.ts";

let tmpDir: string | undefined;

afterEach(() => {
  if (tmpDir) {
    rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = undefined;
  }
});

function buildTaggedPackets(fromIdx: number, count: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    const pkt = makeSyntheticOpusPacket((fromIdx + i) & 0xff, 28);
    pkt[1] = ((fromIdx + i) >> 8) & 0xff;
    pkt[2] = (fromIdx + i) & 0xff;
    out.push(pkt);
  }
  return out;
}

function packetTag(pkt: Uint8Array): number {
  return ((pkt[1] ?? 0) << 8) | (pkt[2] ?? 0);
}

describe("Ogg Opus RFC 3533 / RFC 7845 multi-part streamer & packet slicer", () => {
  test("muxes valid CRC-32 Ogg Opus pages and concatenates multi-part reels skipping 4-packet 80 ms pre-roll overlaps", () => {
    const basePreSkip = 312;
    const part0Packets = buildTaggedPackets(0, 50);
    const part1Overlap = part0Packets.slice(-VENUE_PREROLL_PACKETS);
    const part1Fresh = buildTaggedPackets(50, 50);
    const part2Overlap = part1Fresh.slice(-VENUE_PREROLL_PACKETS);
    const part2Fresh = buildTaggedPackets(100, 40);

    const ogg0 = muxOggOpus({ packets: part0Packets, preSkip: basePreSkip, serial: 0x1234 });
    const ogg1 = muxOggOpus({
      packets: [...part1Overlap, ...part1Fresh],
      preSkip: basePreSkip + VENUE_PREROLL_SAMPLES,
      serial: 0x1235,
    });
    const ogg2 = muxOggOpus({
      packets: [...part2Overlap, ...part2Fresh],
      preSkip: basePreSkip + VENUE_PREROLL_SAMPLES,
      serial: 0x1236,
    });

    for (const buf of [ogg0, ogg1, ogg2]) {
      const pages = parseOggPages(buf, true);
      expect(pages.length).toBeGreaterThanOrEqual(3);
      expect((pages[0]?.headerType ?? 0) & 0x02).toBe(0x02);
      expect((pages[pages.length - 1]?.headerType ?? 0) & 0x04).toBe(0x04);
    }

    const merged = concatOggOpusParts([ogg0, ogg1, ogg2]);
    const parsedMerged = parseOggOpusStream(merged, true);
    expect(parsedMerged.head.preSkip).toBe(basePreSkip);
    expect(parsedMerged.packets).toHaveLength(140);
    expect(parsedMerged.packets.map(packetTag)).toEqual(Array.from({ length: 140 }, (_, i) => i));
    expect(opusPacketSamples48k(parsedMerged.packets[0] ?? new Uint8Array())).toBe(OPUS_PACKET_20MS_SAMPLES);
    expect(oggCrc32(merged.subarray(0, 28 + (merged[26] ?? 0)))).toBeTypeOf("number");
  });

  test("slicePartsForWindow reuses untouched parts zero-copy and packet-slices straddling parts with 80 ms pre-roll", async () => {
    const blobs = new Map<string, Uint8Array>();
    const putRaw = (bytes: Uint8Array): { cid: Cid; size: number } => {
      const cid = Cid.of(RAW, bytes);
      blobs.set(cid.toString(), bytes);
      return { cid, size: bytes.byteLength };
    };

    const part0Bytes = muxOggOpus({ packets: buildTaggedPackets(0, 50), preSkip: 0 });
    const part1Bytes = muxOggOpus({ packets: buildTaggedPackets(50, 50), preSkip: 0 });
    const part2Bytes = muxOggOpus({ packets: buildTaggedPackets(100, 50), preSkip: 0 });

    const c0 = putRaw(part0Bytes);
    const c1 = putRaw(part1Bytes);
    const c2 = putRaw(part2Bytes);

    const makePart = (n: number, cid: Cid, size: number, t0: number): TakePart => ({
      n,
      file: cid.toString(),
      size,
      t0,
      dur: 1000,
      mime: "audio/ogg",
      lv: "34567",
    });

    const reel = {
      reelRef: "did:zu:coord~reel1",
      startMs: 10_000,
      endMs: 13_000,
      parts: [makePart(0, c0.cid, c0.size, 0), makePart(1, c1.cid, c1.size, 1000), makePart(2, c2.cid, c2.size, 2000)],
    };

    const io = {
      readBlob: async (cidText: string) => blobs.get(cidText),
      putBlob: putRaw,
      parseCid: (cidText: string) => Cid.parse(cidText),
    };

    const talkAParts = await slicePartsForWindow([reel], 10_000, 11_400, io);
    expect(talkAParts).toHaveLength(2);
    expect(talkAParts[0]?.file).toBe(c0.cid.toString());
    expect(talkAParts[0]?.dur).toBe(1000);
    expect(talkAParts[1]?.file).not.toBe(c1.cid.toString());
    expect(talkAParts[1]?.dur).toBe(400);

    const talkBParts = await slicePartsForWindow([reel], 11_400, 13_000, io);
    expect(talkBParts).toHaveLength(2);
    expect(talkBParts[0]?.file).not.toBe(c1.cid.toString());
    expect(talkBParts[0]?.dur).toBe(600);
    expect(talkBParts[1]?.file).toBe(c2.cid.toString());
    expect(talkBParts[1]?.t0).toBe(600);

    const secondHalfSliceBytes = blobs.get(talkBParts[0]?.file ?? "");
    expect(secondHalfSliceBytes).toBeDefined();
    const parsedSecondHalf = parseOggOpusStream(secondHalfSliceBytes ?? new Uint8Array(), true);
    expect(parsedSecondHalf.head.preSkip).toBe(VENUE_PREROLL_SAMPLES);
    expect(parsedSecondHalf.packets).toHaveLength(30 + VENUE_PREROLL_PACKETS);
    expect(packetTag(parsedSecondHalf.packets[0] ?? new Uint8Array())).toBe(70 - VENUE_PREROLL_PACKETS);

    blobs.delete(c1.cid.toString());
    expect(await slicePartsForWindow([reel], 10_000, 11_400, io)).toEqual([]);
    const directSlice = sliceOggOpusBytes(part1Bytes, 400, 1000);
    expect(directSlice.preSkip).toBe(VENUE_PREROLL_SAMPLES);
    expect(directSlice.durationMs).toBe(600);
  });

  test("svc-zutalk meters Ogg Opus duration via OpusHead pre_skip and final granule_position alongside WAV", async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "pol-venue-ogg-meter-"));
    const twelveSecPackets = buildTaggedPackets(0, 600);
    const oggBytes = muxOggOpus({ packets: twelveSecPackets, preSkip: 312, serial: 0x99 });
    const oggFile = join(tmpDir, "sample.ogg");
    writeFileSync(oggFile, oggBytes);

    expect(oggOpusDurationSeconds(oggFile, oggBytes.byteLength)).toBe(12);

    const exactTenSecPackets = buildTaggedPackets(0, 504);
    const tenSecOgg = muxOggOpus({
      packets: exactTenSecPackets,
      preSkip: VENUE_PREROLL_SAMPLES,
      endGranulePosition: BigInt(VENUE_PREROLL_SAMPLES + 10 * 48_000),
    });
    const tenSecPath = join(tmpDir, "ten.ogg");
    writeFileSync(tenSecPath, tenSecOgg);
    expect(oggOpusDurationSeconds(tenSecPath, tenSecOgg.byteLength)).toBe(10);

    const storageDir = join(tmpDir, "storage");
    const storage = new Storage(storageDir);
    try {
      let uploadedContentType = "";
      const fetcher: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === "/v1/files" && init?.method === "POST") {
          const body = init.body;
          if (body instanceof ReadableStream) {
            const reader = body.getReader();
            const chunks: Uint8Array[] = [];
            for (;;) {
              const r = await reader.read();
              if (r.done) break;
              chunks.push(r.value);
            }
            const firstChunkText = new TextDecoder().decode(chunks[0] ?? new Uint8Array());
            uploadedContentType = firstChunkText;
          }
          return new Response(JSON.stringify({ id: "file-ogg-1" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.pathname === "/v1/transcriptions" && init?.method === "POST") {
          return new Response(JSON.stringify({ id: "job-ogg-1" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.pathname === "/v1/transcriptions/job-ogg-1" && (!init?.method || init.method === "GET")) {
          return new Response(JSON.stringify({ id: "job-ogg-1", status: "completed" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.pathname === "/v1/transcriptions/job-ogg-1/transcript") {
          return new Response(
            JSON.stringify({
              tokens: [{ text: "Opus works.", start_ms: 0, end_ms: 900, speaker: "1", language: "en" }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
      };

      const validated = ZutalkConfig["~standard"].validate({
        sonioxBase: "https://soniox.test",
        pollMs: 10,
        residentMonthlyMicros: 1_000,
        asyncMicrosPerSecond: 28,
      });
      if (validated instanceof Promise || "issues" in validated) throw new Error("invalid zutalk config");

      const residentDid = "did:zu:residaaaaaaaaaaaaaaaaaaa";
      const cityDid = "did:zu:cityaaaaaaaaaaaaaaaaaaaa";
      const svc = zutalkProvider({
        config: validated.value,
        storage,
        city: cityDid,
        sttKeys: new KeyState("soniox-key"),
        aiKeys: new KeyState(undefined),
        is: (asker, who) => who === "resident" && asker === residentDid,
        maySignGrant: () => false,
        now: () => Date.UTC(2026, 10, 20, 10, 0, 0),
        fetcher,
        sleep: async () => {},
      });

      const res = await svc.call("upload", { chunk: tenSecOgg, done: true }, { asker: residentDid, to: cityDid });
      expect(typeof res.job).toBe("string");
      await svc.idle();

      const quota = await svc.call("quota", {}, { asker: residentDid, to: cityDid });
      expect(quota.monthlyUsed).toBe(10 * 28);
      expect(uploadedContentType).toContain('filename="recording.ogg"');
      expect(uploadedContentType).toContain("Content-Type: audio/ogg");
    } finally {
      storage.close();
    }
  });
});
