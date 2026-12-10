import type { TakePart } from "@pol/app-kit/kinds";
import type { BlobRef, Cid } from "@pol/zu";

export const OPUS_CLOCK_HZ = 48_000;
export const OPUS_PACKET_20MS_SAMPLES = 960;
export const VENUE_PREROLL_PACKETS = 4;
export const VENUE_PREROLL_SAMPLES = VENUE_PREROLL_PACKETS * OPUS_PACKET_20MS_SAMPLES;

const OGG_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = (i << 24) >>> 0;
    for (let bit = 0; bit < 8; bit++) {
      r = (r & 0x80000000) !== 0 ? ((r << 1) ^ 0x04c11db7) >>> 0 : (r << 1) >>> 0;
    }
    table[i] = r;
  }
  return table;
})();

export function oggCrc32(page: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < page.byteLength; i++) {
    const byte = i >= 22 && i < 26 ? 0 : (page[i] ?? 0);
    crc = (((crc << 8) >>> 0) ^ (OGG_CRC_TABLE[((crc >>> 24) ^ byte) & 0xff] ?? 0)) >>> 0;
  }
  return crc >>> 0;
}

export interface OggPage {
  readonly headerType: number;
  readonly granulePosition: bigint;
  readonly serial: number;
  readonly sequence: number;
  readonly segments: Uint8Array;
  readonly body: Uint8Array;
}

export interface OpusHead {
  readonly version: number;
  readonly channels: number;
  readonly preSkip: number;
  readonly inputSampleRate: number;
  readonly outputGain: number;
  readonly mappingFamily: number;
  readonly raw: Uint8Array;
}

export interface ParsedOggOpus {
  readonly serial: number;
  readonly head: OpusHead;
  readonly tags: Uint8Array;
  readonly packets: readonly Uint8Array[];
  readonly totalPacketSamples: number;
  readonly lastGranulePosition: bigint;
}

export interface VenueReelAudioSliceSource {
  readonly reelRef: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly parts: readonly TakePart[];
}

export interface SlicePartsIo {
  readBlob(cidText: string): Promise<Uint8Array | undefined>;
  putBlob(bytes: Uint8Array): { readonly cid: Cid; readonly size: number };
  parseCid(cidText: string): Cid;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(bytes[offset + i] ?? 0);
  }
  return out;
}

function writeAscii(target: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    target[offset + i] = text.charCodeAt(i);
  }
}

export function encodeOggPage(input: {
  readonly headerType: number;
  readonly granulePosition: bigint;
  readonly serial: number;
  readonly sequence: number;
  readonly segments: Uint8Array;
  readonly body: Uint8Array;
}): Uint8Array {
  const segCount = input.segments.byteLength;
  if (segCount > 255) throw new Error("Ogg page exceeds 255 lacing segments.");
  const page = new Uint8Array(27 + segCount + input.body.byteLength);
  const view = new DataView(page.buffer);
  writeAscii(page, 0, "OggS");
  page[4] = 0;
  page[5] = input.headerType & 0xff;
  view.setBigInt64(6, input.granulePosition, true);
  view.setUint32(14, input.serial >>> 0, true);
  view.setUint32(18, input.sequence >>> 0, true);
  view.setUint32(22, 0, true);
  page[26] = segCount;
  page.set(input.segments, 27);
  page.set(input.body, 27 + segCount);
  view.setUint32(22, oggCrc32(page), true);
  return page;
}

export function parseOggPages(bytes: Uint8Array, verifyCrc = true): OggPage[] {
  const pages: OggPage[] = [];
  let pos = 0;
  while (pos + 27 <= bytes.byteLength) {
    if (bytes[pos] !== 0x4f || bytes[pos + 1] !== 0x67 || bytes[pos + 2] !== 0x67 || bytes[pos + 3] !== 0x53 || bytes[pos + 4] !== 0) {
      throw new Error(`Invalid OggS page magic at offset ${pos}.`);
    }
    const segCount = bytes[pos + 26] ?? 0;
    if (pos + 27 + segCount > bytes.byteLength) {
      throw new Error("Truncated Ogg page segment table.");
    }
    let bodyLen = 0;
    for (let i = 0; i < segCount; i++) {
      bodyLen += bytes[pos + 27 + i] ?? 0;
    }
    const pageLen = 27 + segCount + bodyLen;
    if (pos + pageLen > bytes.byteLength) {
      throw new Error("Truncated Ogg page payload.");
    }
    const rawPage = bytes.subarray(pos, pos + pageLen);
    const view = new DataView(rawPage.buffer, rawPage.byteOffset, rawPage.byteLength);
    if (verifyCrc) {
      const expected = view.getUint32(22, true);
      const actual = oggCrc32(rawPage);
      if (expected !== actual) {
        throw new Error(`Ogg page CRC mismatch at offset ${pos}.`);
      }
    }
    pages.push({
      headerType: rawPage[5] ?? 0,
      granulePosition: view.getBigInt64(6, true),
      serial: view.getUint32(14, true),
      sequence: view.getUint32(18, true),
      segments: rawPage.slice(27, 27 + segCount),
      body: rawPage.slice(27 + segCount, pageLen),
    });
    pos += pageLen;
  }
  if (pos !== bytes.byteLength) {
    throw new Error("Trailing incomplete Ogg page bytes.");
  }
  return pages;
}

export function opusPacketSamples48k(packet: Uint8Array): number {
  if (packet.byteLength === 0) return 0;
  const toc = packet[0] ?? 0;
  const config = (toc >> 3) & 0x1f;
  let frameSamples: number;
  if (config < 12) {
    const table = [480, 960, 1920, 2880] as const;
    frameSamples = table[config & 3] ?? 960;
  } else if (config < 16) {
    frameSamples = (config & 1) === 0 ? 480 : 960;
  } else {
    const table = [120, 240, 480, 960] as const;
    frameSamples = table[config & 3] ?? 960;
  }
  const code = toc & 0x03;
  let frameCount = 1;
  if (code === 1 || code === 2) {
    frameCount = 2;
  } else if (code === 3) {
    frameCount = Math.max(1, (packet[1] ?? 1) & 0x3f);
  }
  return frameSamples * frameCount;
}

function parseOpusHead(packet: Uint8Array): OpusHead {
  if (packet.byteLength < 19 || readAscii(packet, 0, 8) !== "OpusHead") {
    throw new Error("Missing OpusHead identification packet.");
  }
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  return {
    version: packet[8] ?? 1,
    channels: packet[9] ?? 1,
    preSkip: view.getUint16(10, true),
    inputSampleRate: view.getUint32(12, true),
    outputGain: view.getInt16(16, true),
    mappingFamily: packet[18] ?? 0,
    raw: packet.slice(),
  };
}

function buildOpusHeadPacket(opts: {
  readonly channels?: number;
  readonly preSkip: number;
  readonly inputSampleRate?: number;
  readonly outputGain?: number;
  readonly template?: OpusHead;
}): Uint8Array {
  const preSkipClamped = Math.max(0, Math.min(65_535, Math.round(opts.preSkip)));
  if (opts.template) {
    const copy = opts.template.raw.slice();
    new DataView(copy.buffer, copy.byteOffset, copy.byteLength).setUint16(10, preSkipClamped, true);
    return copy;
  }
  const out = new Uint8Array(19);
  const view = new DataView(out.buffer);
  writeAscii(out, 0, "OpusHead");
  out[8] = 1;
  out[9] = opts.channels ?? 1;
  view.setUint16(10, preSkipClamped, true);
  view.setUint32(12, opts.inputSampleRate ?? 16_000, true);
  view.setInt16(16, opts.outputGain ?? 0, true);
  out[18] = 0;
  return out;
}

function defaultOpusTagsPacket(vendor = "pol-svc-venue"): Uint8Array {
  const vendorBytes = new TextEncoder().encode(vendor);
  const out = new Uint8Array(8 + 4 + vendorBytes.byteLength + 4);
  const view = new DataView(out.buffer);
  writeAscii(out, 0, "OpusTags");
  view.setUint32(8, vendorBytes.byteLength, true);
  out.set(vendorBytes, 12);
  view.setUint32(12 + vendorBytes.byteLength, 0, true);
  return out;
}

function lacingForPacket(byteLength: number): number[] {
  const segs: number[] = [];
  let rem = byteLength;
  while (rem >= 255) {
    segs.push(255);
    rem -= 255;
  }
  segs.push(rem);
  return segs;
}

export function parseOggOpusStream(bytes: Uint8Array, verifyCrc = true): ParsedOggOpus {
  const pages = parseOggPages(bytes, verifyCrc);
  if (pages.length < 2) {
    throw new Error("Ogg Opus stream requires OpusHead and OpusTags pages.");
  }
  const allPackets: Uint8Array[] = [];
  let carry: Uint8Array[] = [];
  let carryLen = 0;
  let lastGranule = 0n;

  const flushCarry = (): void => {
    if (carry.length === 1 && carry[0]) {
      allPackets.push(carry[0]);
    } else {
      const merged = new Uint8Array(carryLen);
      let off = 0;
      for (const piece of carry) {
        merged.set(piece, off);
        off += piece.byteLength;
      }
      allPackets.push(merged);
    }
    carry = [];
    carryLen = 0;
  };

  for (const page of pages) {
    if (page.granulePosition > 0n) lastGranule = page.granulePosition;
    let bodyOff = 0;
    for (let i = 0; i < page.segments.byteLength; i++) {
      const segLen = page.segments[i] ?? 0;
      const chunk = page.body.subarray(bodyOff, bodyOff + segLen);
      bodyOff += segLen;
      if (segLen > 0) {
        carry.push(chunk);
        carryLen += segLen;
      }
      if (segLen < 255) {
        flushCarry();
      }
    }
  }

  const headPacket = allPackets[0];
  const tagsPacket = allPackets[1];
  if (!headPacket || !tagsPacket || readAscii(tagsPacket, 0, 8) !== "OpusTags") {
    throw new Error("Ogg Opus stream missing OpusTags header packet.");
  }
  const head = parseOpusHead(headPacket);
  const audioPackets = allPackets.slice(2);
  let totalSamples = 0;
  for (const pkt of audioPackets) {
    totalSamples += opusPacketSamples48k(pkt);
  }
  return {
    serial: pages[0]?.serial ?? 1,
    head,
    tags: tagsPacket,
    packets: audioPackets,
    totalPacketSamples: totalSamples,
    lastGranulePosition: lastGranule > 0n ? lastGranule : BigInt(totalSamples),
  };
}

export function muxOggOpus(opts: {
  readonly packets: readonly Uint8Array[];
  readonly preSkip?: number;
  readonly headTemplate?: OpusHead;
  readonly tagsPacket?: Uint8Array;
  readonly channels?: number;
  readonly inputSampleRate?: number;
  readonly serial?: number;
  readonly endGranulePosition?: bigint;
  readonly packetsPerPage?: number;
}): Uint8Array {
  const serial = (opts.serial ?? opts.headTemplate?.inputSampleRate ?? 0x56454e55) >>> 0;
  const preSkip = opts.preSkip ?? opts.headTemplate?.preSkip ?? 0;
  const headPkt = buildOpusHeadPacket({
    preSkip,
    ...(opts.headTemplate ? { template: opts.headTemplate } : {}),
    ...(opts.channels !== undefined ? { channels: opts.channels } : {}),
    ...(opts.inputSampleRate !== undefined ? { inputSampleRate: opts.inputSampleRate } : {}),
  });
  const tagsPkt = opts.tagsPacket ?? defaultOpusTagsPacket();
  const maxPerPage = Math.max(1, Math.min(50, opts.packetsPerPage ?? 25));

  const encodedPages: Uint8Array[] = [];
  let seq = 0;

  encodedPages.push(
    encodeOggPage({
      headerType: 0x02,
      granulePosition: 0n,
      serial,
      sequence: seq++,
      segments: Uint8Array.from(lacingForPacket(headPkt.byteLength)),
      body: headPkt,
    }),
  );

  encodedPages.push(
    encodeOggPage({
      headerType: opts.packets.length === 0 ? 0x04 : 0x00,
      granulePosition: 0n,
      serial,
      sequence: seq++,
      segments: Uint8Array.from(lacingForPacket(tagsPkt.byteLength)),
      body: tagsPkt,
    }),
  );

  let cumulativeSamples = 0n;
  let batchSegments: number[] = [];
  let batchChunks: Uint8Array[] = [];
  let batchBytes = 0;
  let batchCount = 0;

  const flushAudioPage = (isLast: boolean): void => {
    if (batchCount === 0) return;
    const body = new Uint8Array(batchBytes);
    let off = 0;
    for (const c of batchChunks) {
      body.set(c, off);
      off += c.byteLength;
    }
    const granule =
      isLast && opts.endGranulePosition !== undefined && opts.endGranulePosition > 0n && opts.endGranulePosition < cumulativeSamples
        ? opts.endGranulePosition
        : cumulativeSamples;
    encodedPages.push(
      encodeOggPage({
        headerType: isLast ? 0x04 : 0x00,
        granulePosition: granule,
        serial,
        sequence: seq++,
        segments: Uint8Array.from(batchSegments),
        body,
      }),
    );
    batchSegments = [];
    batchChunks = [];
    batchBytes = 0;
    batchCount = 0;
  };

  for (let i = 0; i < opts.packets.length; i++) {
    const pkt = opts.packets[i];
    if (!pkt) continue;
    const lacing = lacingForPacket(pkt.byteLength);
    if (lacing.length > 255) {
      let remOff = 0;
      let firstFrag = true;
      flushAudioPage(false);
      while (remOff < pkt.byteLength || firstFrag) {
        const takeSegs = Math.min(255, Math.ceil((pkt.byteLength - remOff + 1) / 255));
        const segs: number[] = [];
        let fragBytes = 0;
        let finishedPacket = false;
        for (let s = 0; s < takeSegs; s++) {
          const left = pkt.byteLength - remOff - fragBytes;
          if (left >= 255) {
            segs.push(255);
            fragBytes += 255;
          } else {
            segs.push(left);
            fragBytes += left;
            finishedPacket = true;
            break;
          }
        }
        const chunk = pkt.subarray(remOff, remOff + fragBytes);
        remOff += fragBytes;
        if (finishedPacket) {
          cumulativeSamples += BigInt(opusPacketSamples48k(pkt));
        }
        const isLastPkt = i === opts.packets.length - 1 && finishedPacket;
        encodedPages.push(
          encodeOggPage({
            headerType: (!firstFrag ? 0x01 : 0x00) | (isLastPkt ? 0x04 : 0x00),
            granulePosition: finishedPacket ? cumulativeSamples : -1n,
            serial,
            sequence: seq++,
            segments: Uint8Array.from(segs),
            body: chunk,
          }),
        );
        firstFrag = false;
        if (finishedPacket) break;
      }
      continue;
    }

    if (batchSegments.length + lacing.length > 255 || batchCount >= maxPerPage) {
      flushAudioPage(false);
    }
    batchSegments.push(...lacing);
    batchChunks.push(pkt);
    batchBytes += pkt.byteLength;
    batchCount += 1;
    cumulativeSamples += BigInt(opusPacketSamples48k(pkt));
    if (i === opts.packets.length - 1) {
      flushAudioPage(true);
    }
  }

  let totalBytes = 0;
  for (const p of encodedPages) totalBytes += p.byteLength;
  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (const p of encodedPages) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

export function makeSyntheticOpusPacket(tagByte = 0, payloadBytes = 24): Uint8Array {
  const pkt = new Uint8Array(Math.max(2, payloadBytes));
  pkt[0] = (9 << 3) | 0;
  for (let i = 1; i < pkt.byteLength; i++) {
    pkt[i] = (tagByte + i) & 0xff;
  }
  return pkt;
}

export function concatOggOpusParts(partBuffers: readonly Uint8Array[]): Uint8Array {
  if (partBuffers.length === 0) {
    return muxOggOpus({ packets: [] });
  }
  const firstBuf = partBuffers[0];
  if (!firstBuf) return muxOggOpus({ packets: [] });
  if (partBuffers.length === 1) {
    parseOggOpusStream(firstBuf);
    return firstBuf;
  }

  const first = parseOggOpusStream(firstBuf);
  const basePreSkip = first.head.preSkip;
  const mergedPackets: Uint8Array[] = [...first.packets];

  for (let idx = 1; idx < partBuffers.length; idx++) {
    const buf = partBuffers[idx];
    if (!buf) continue;
    const parsed = parseOggOpusStream(buf);
    const skipTargetSamples =
      parsed.head.preSkip > basePreSkip
        ? parsed.head.preSkip - basePreSkip
        : parsed.head.preSkip >= VENUE_PREROLL_SAMPLES
          ? VENUE_PREROLL_SAMPLES
          : 0;

    let skippedSamples = 0;
    let startPacket = 0;
    while (startPacket < parsed.packets.length && skippedSamples < skipTargetSamples) {
      const pkt = parsed.packets[startPacket];
      if (!pkt) break;
      const s = opusPacketSamples48k(pkt);
      if (skippedSamples + s > skipTargetSamples && skippedSamples > 0) break;
      skippedSamples += s;
      startPacket += 1;
    }
    for (let p = startPacket; p < parsed.packets.length; p++) {
      const pkt = parsed.packets[p];
      if (pkt) mergedPackets.push(pkt);
    }
  }

  return muxOggOpus({
    packets: mergedPackets,
    preSkip: basePreSkip,
    headTemplate: first.head,
    tagsPacket: first.tags,
    serial: first.serial,
  });
}

export function sliceOggOpusBytes(
  bytes: Uint8Array,
  relFromMs: number,
  relToMs: number,
): { readonly bytes: Uint8Array; readonly durationMs: number; readonly preSkip: number; readonly packetCount: number } {
  const parsed = parseOggOpusStream(bytes);
  const startSample = Math.max(0, Math.round((relFromMs * OPUS_CLOCK_HZ) / 1000));
  const endSample = Math.max(startSample + OPUS_PACKET_20MS_SAMPLES, Math.round((relToMs * OPUS_CLOCK_HZ) / 1000));

  interface PacketSpan {
    readonly packet: Uint8Array;
    readonly playStart: number;
    readonly playEnd: number;
    readonly rawSamples: number;
  }

  const spans: PacketSpan[] = [];
  let rawCursor = 0;
  for (const pkt of parsed.packets) {
    const s = opusPacketSamples48k(pkt);
    const playStart = rawCursor - parsed.head.preSkip;
    const playEnd = playStart + s;
    spans.push({ packet: pkt, playStart, playEnd, rawSamples: s });
    rawCursor += s;
  }

  let firstIdx = spans.findIndex((sp) => sp.playEnd > startSample);
  if (firstIdx < 0) firstIdx = Math.max(0, spans.length - 1);
  let lastIdx = firstIdx;
  for (let i = firstIdx; i < spans.length; i++) {
    const sp = spans[i];
    if (!sp || sp.playStart >= endSample) break;
    lastIdx = i;
  }

  const preRollStartIdx = firstIdx > 0 ? Math.max(0, firstIdx - VENUE_PREROLL_PACKETS) : 0;
  const selectedPackets: Uint8Array[] = [];
  let preRollRawSamples = 0;
  for (let i = preRollStartIdx; i <= lastIdx; i++) {
    const sp = spans[i];
    if (!sp) continue;
    selectedPackets.push(sp.packet);
    if (i < firstIdx) preRollRawSamples += sp.rawSamples;
  }

  const firstSpan = spans[firstIdx];
  const intraOffset = firstSpan ? Math.max(0, startSample - Math.max(0, firstSpan.playStart)) : 0;
  const newPreSkip =
    firstIdx === 0 ? Math.min(65_535, parsed.head.preSkip + startSample) : Math.min(65_535, preRollRawSamples + intraOffset);

  let totalSelectedSamples = 0;
  for (const pkt of selectedPackets) totalSelectedSamples += opusPacketSamples48k(pkt);
  const targetPlaySamples = Math.max(OPUS_PACKET_20MS_SAMPLES, Math.min(totalSelectedSamples - newPreSkip, endSample - startSample));
  const endGranule = BigInt(newPreSkip + targetPlaySamples);
  const muxed = muxOggOpus({
    packets: selectedPackets,
    preSkip: newPreSkip,
    headTemplate: parsed.head,
    tagsPacket: parsed.tags,
    serial: parsed.serial,
    endGranulePosition: endGranule,
  });

  return {
    bytes: muxed,
    durationMs: Math.max(20, Math.round((targetPlaySamples * 1000) / OPUS_CLOCK_HZ)),
    preSkip: newPreSkip,
    packetCount: selectedPackets.length,
  };
}

function sliceLevelBars(lv: string, partDurMs: number, relFromMs: number, relToMs: number): string {
  if (!lv || partDurMs <= 0) {
    return "5".repeat(Math.max(1, Math.min(3600, Math.round((relToMs - relFromMs) / 1000))));
  }
  const startIdx = Math.max(0, Math.floor((relFromMs / partDurMs) * lv.length));
  const endIdx = Math.min(lv.length, Math.max(startIdx + 1, Math.ceil((relToMs / partDurMs) * lv.length)));
  return lv.slice(startIdx, endIdx) || "5";
}

function makeBlobRef(cid: Cid, mime: string, size: number): BlobRef {
  return { $type: "blob", ref: cid, mime, size };
}

export async function slicePartsForWindow(
  reels: readonly VenueReelAudioSliceSource[],
  fromMs: number,
  toMs: number,
  io: SlicePartsIo,
): Promise<TakePart[]> {
  interface CandidatePart {
    readonly part: TakePart;
    readonly wallStartMs: number;
    readonly wallEndMs: number;
  }

  const orderedReels = [...reels].sort((a, b) => a.startMs - b.startMs || (a.reelRef < b.reelRef ? -1 : 1));
  const candidates: CandidatePart[] = [];
  let maxWallEndSoFar = Number.NEGATIVE_INFINITY;

  for (const reel of orderedReels) {
    const sortedParts = [...reel.parts].sort((a, b) => a.n - b.n || a.t0 - b.t0);
    for (const part of sortedParts) {
      const wallStartMs = reel.startMs + part.t0;
      const wallEndMs = wallStartMs + part.dur;
      if (wallEndMs <= fromMs || wallStartMs >= toMs) continue;
      if (wallEndMs <= maxWallEndSoFar + 40) continue;
      const effectiveStart = Math.max(wallStartMs, maxWallEndSoFar > fromMs ? maxWallEndSoFar : wallStartMs);
      candidates.push({ part, wallStartMs: effectiveStart, wallEndMs });
      if (wallEndMs > maxWallEndSoFar) maxWallEndSoFar = wallEndMs;
    }
  }

  const out: TakePart[] = [];
  let nextN = 0;
  let cursorT0 = 0;

  for (const item of candidates) {
    const rawWallStart = item.wallStartMs;
    const partActualWallStart = item.wallEndMs - item.part.dur;
    const clipStartWall = Math.max(fromMs, rawWallStart);
    const clipEndWall = Math.min(toMs, item.wallEndMs);
    if (clipEndWall - clipStartWall < 20) continue;

    const relFromMs = Math.max(0, clipStartWall - partActualWallStart);
    const relToMs = Math.min(item.part.dur, clipEndWall - partActualWallStart);
    const untouched = relFromMs <= 20 && item.part.dur - relToMs <= 20;

    if (untouched) {
      const cid = io.parseCid(item.part.file);
      out.push({
        n: nextN++,
        file: item.part.file,
        size: item.part.size,
        t0: cursorT0,
        dur: item.part.dur,
        mime: "audio/ogg",
        lv: item.part.lv || "5",
        blob: makeBlobRef(cid, "audio/ogg", item.part.size),
      });
      cursorT0 += item.part.dur;
      continue;
    }

    const rawBytes = await io.readBlob(item.part.file);
    if (!rawBytes) {
      const cid = io.parseCid(item.part.file);
      out.push({
        n: nextN++,
        file: item.part.file,
        size: item.part.size,
        t0: cursorT0,
        dur: item.part.dur,
        mime: "audio/ogg",
        lv: item.part.lv || "5",
        blob: makeBlobRef(cid, "audio/ogg", item.part.size),
      });
      cursorT0 += item.part.dur;
      continue;
    }

    const sliced = sliceOggOpusBytes(rawBytes, relFromMs, relToMs);
    const stored = io.putBlob(sliced.bytes);
    out.push({
      n: nextN++,
      file: stored.cid.toString(),
      size: stored.size,
      t0: cursorT0,
      dur: sliced.durationMs,
      mime: "audio/ogg",
      lv: sliceLevelBars(item.part.lv, item.part.dur, relFromMs, relToMs),
      blob: makeBlobRef(stored.cid, "audio/ogg", stored.size),
    });
    cursorT0 += sliced.durationMs;
  }

  return out;
}
