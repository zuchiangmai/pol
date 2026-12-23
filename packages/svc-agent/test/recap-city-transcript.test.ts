import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ArchiveTranslations, TAPE_FILE_TYPE, transcriptBytes, translationBytes } from "@pol/app-kit";
import { deliver, Storage as HostStorage, staticKeys } from "@pol/host";
import {
  blobRef,
  bodyCid,
  Cid,
  createGenesis,
  nextAt,
  RAW,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  resolvePath,
  rotationKey,
  secretKeySigner,
  signRecord,
  sortPrev,
  toHex,
  type ValueMap,
} from "@pol/zu";
import { expect, onTestFinished, test } from "vitest";
import { nextRecap, recapCandidates, recapVersion } from "../src/recap-sources.ts";

const SAMPLE_SLIDES_PDF = new TextEncoder().encode(
  [
    "%PDF-1.4",
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /MediaBox [0 0 960 540] /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R >> endobj",
    "%%EOF",
  ].join("\n"),
);

function writeRawBlob(root: string, bytes: Uint8Array, mime: string) {
  const cid = Cid.of(RAW, bytes);
  const target = join(root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, target);
  return { cid, cidStr: cid.toString(), size: bytes.byteLength, ref: blobRef(bytes, mime) };
}

async function setupCity() {
  const dir = mkdtempSync(join(tmpdir(), "pol-recap-city-tr-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  let nowMs = 1_797_050_000_000;
  const storage = new HostStorage(dir, { now: () => nowMs });
  onTestFinished(() => storage.close());

  const citySigner = secretKeySigner(randomSecretKey());
  const hostSigner = secretKeySigner(randomSecretKey());
  const otherSigner = secretKeySigner(randomSecretKey());
  const { did: CITY } = await createGenesis({
    rotation: rotationKey("p256", randomRotationSecret("p256")),
    zuKeys: [citySigner.pub],
  });
  const { did: HOST } = await createGenesis({
    rotation: rotationKey("p256", randomRotationSecret("p256")),
    zuKeys: [hostSigner.pub],
  });
  const { did: OTHER } = await createGenesis({
    rotation: rotationKey("p256", randomRotationSecret("p256")),
    zuKeys: [otherSigner.pub],
  });
  const resolver = staticKeys({ [CITY]: [citySigner.pub], [HOST]: [hostSigner.pub], [OTHER]: [otherSigner.pub] });

  const put = async (by: string, signer: ReturnType<typeof secretKeySigner>, type: string, key: string, body: ValueMap) => {
    const held = storage.existing(by)?.atPath(type, key) ?? [];
    const { current } = resolvePath(held, storage.lookup);
    const prev = sortPrev(current.map((r) => r.cid));
    const last = held.reduce((m, r) => Math.max(m, Number(r.header.at)), Number.NEGATIVE_INFINITY);
    const bCid = bodyCid(body);
    nowMs += 100;
    const signed = await signRecord(
      {
        by,
        to: CITY,
        type,
        key,
        at: nextAt(
          nowMs,
          current.map((r) => r.header.at),
          Number.isFinite(last) ? last : undefined,
        ),
        ...(prev.length > 0 ? { prev } : {}),
        body: bCid,
      },
      signer,
    );
    const cid = recordCid(signed);
    const res = await deliver({ storage, keys: resolver }, { recs: [signed], blocks: { [bCid.toString()]: body } });
    expect(res[cid.toString()]).toBe("ok");
  };

  const is = (_did: string | undefined, who: import("@pol/svc-kit").Who) => who === "resident" || who === "coordinator" || who === "anyone";
  return { dir, now: () => nowMs, storage, CITY, HOST, OTHER, citySigner, hostSigner, otherSigner, put, is };
}

test("Recap folds city-signed arc/tr gap patches onto partial author transcripts and refreshes sessionId", async () => {
  const { dir, now, storage, CITY, HOST, OTHER, citySigner, hostSigner, otherSigner, put, is } = await setupCity();
  const start = now() - 7_500_000;
  const end = start + 7_320_000;
  const eventRef = `${HOST}~talk-gap`;
  await put(HOST, hostSigner, "ev/event", "talk-gap", {
    title: "Long Workshop",
    about: "",
    place: "Main Hall",
    start,
    end,
  });

  const pdf = writeRawBlob(dir, SAMPLE_SLIDES_PDF, "application/pdf");
  await put(HOST, hostSigner, "arc/file", "slides", {
    kind: "file",
    title: "Workshop Slides",
    event: eventRef,
    pages: 1,
    file: { cid: pdf.cidStr, type: "application/pdf", name: "slides.pdf", size: pdf.size, blob: pdf.ref },
  });

  const audioPart1 = writeRawBlob(dir, new Uint8Array([1, 2, 3, 4]), "audio/ogg");
  const audioPart2 = writeRawBlob(dir, new Uint8Array([5, 6, 7, 8]), "audio/ogg");
  const authorTr = writeRawBlob(
    dir,
    transcriptBytes({
      segs: [
        { t: 10_000, d: 5_000, sp: "1", text: "Opening thesis from minute zero." },
        { t: 4_310_000, d: 5_000, sp: "1", text: "Last author cue at minute seventy-two." },
      ],
    }),
    TAPE_FILE_TYPE,
  );
  const takeRef = `${HOST}~rec-gap`;
  await put(HOST, hostSigner, "tape/take", "rec-gap", {
    event: eventRef,
    title: "Long Workshop Recording",
    start,
    end,
    mime: "audio/ogg",
    parts: [
      { n: 0, t0: 0, dur: 4_320_000, lv: "", mime: "audio/ogg", file: audioPart1.cidStr, size: audioPart1.size, blob: audioPart1.ref },
      {
        n: 1,
        t0: 4_320_000,
        dur: 3_000_000,
        lv: "",
        mime: "audio/ogg",
        file: audioPart2.cidStr,
        size: audioPart2.size,
        blob: audioPart2.ref,
      },
    ],
    text: { file: authorTr.cidStr, size: authorTr.size, blob: authorTr.ref },
  });

  const baseOpts = { storage, city: CITY, is, now: now(), delay: 0, since: 0, manual: true, review: true, history: [] as const };
  const versionBefore = recapVersion(storage, CITY);
  const before = await nextRecap(baseOpts);
  expect(before).toBeDefined();
  expect(before?.source.transcript).toBe(authorTr.cidStr);
  expect(before?.source.transcriptPatches).toBeUndefined();
  expect(before?.material).toContain("Last author cue at minute seventy-two.");
  expect(before?.material).not.toContain("Recovered closing synthesis at minute one hundred twenty.");

  const untrustedPatch = writeRawBlob(
    dir,
    translationBytes({ lang: "", segs: [{ t: 5_000_000, text: "Untrusted resident injection." }] }),
    TAPE_FILE_TYPE,
  );
  await put(OTHER, otherSigner, ArchiveTranslations.type, "untrusted-gap", {
    take: takeRef,
    lang: "",
    file: untrustedPatch.cidStr,
    size: untrustedPatch.size,
    blob: untrustedPatch.ref,
  });
  const afterUntrusted = await nextRecap({ ...baseOpts, now: now() });
  expect(afterUntrusted?.source.id).toBe(before?.source.id);
  expect(afterUntrusted?.material).not.toContain("Untrusted resident injection.");

  const cityPatch = writeRawBlob(
    dir,
    translationBytes({
      lang: "",
      segs: [
        { t: 10_000, text: "Should not overwrite author opening." },
        { t: 7_200_000, text: "Recovered closing synthesis at minute one hundred twenty." },
      ],
    }),
    TAPE_FILE_TYPE,
  );
  await put(CITY, citySigner, ArchiveTranslations.type, "city-gap", {
    take: takeRef,
    lang: "",
    file: cityPatch.cidStr,
    size: cityPatch.size,
    blob: cityPatch.ref,
  });

  expect(recapVersion(storage, CITY)).not.toBe(versionBefore);
  const afterCity = await nextRecap({ ...baseOpts, now: now() });
  expect(afterCity).toBeDefined();
  expect(afterCity?.source.id).not.toBe(before?.source.id);
  expect(afterCity?.source.transcript).toBe(authorTr.cidStr);
  expect(afterCity?.source.transcriptPatches).toEqual([cityPatch.cidStr]);
  expect(afterCity?.material).toContain("Opening thesis from minute zero.");
  expect(afterCity?.material).not.toContain("Should not overwrite author opening.");
  expect(afterCity?.material).toContain("Recovered closing synthesis at minute one hundred twenty.");
});

test("Recap uses city-signed arc/tr when a take has no author transcript and ignores stale patches on venue-take", async () => {
  const { dir, now, storage, CITY, HOST, citySigner, hostSigner, put, is } = await setupCity();
  const start = now() - 600_000;
  const end = start + 300_000;
  const eventRef = `${HOST}~audio-only`;
  await put(HOST, hostSigner, "ev/event", "audio-only", {
    title: "Audio Only Session",
    about: "",
    place: "Studio",
    start,
    end,
  });

  const pdf = writeRawBlob(dir, SAMPLE_SLIDES_PDF, "application/pdf");
  await put(HOST, hostSigner, "arc/file", "slides-2", {
    kind: "file",
    title: "Studio Slides",
    event: eventRef,
    pages: 1,
    file: { cid: pdf.cidStr, type: "application/pdf", name: "slides.pdf", size: pdf.size, blob: pdf.ref },
  });

  const audio = writeRawBlob(dir, new Uint8Array([9, 8, 7, 6]), "audio/ogg");
  const venueTakeRef = `${CITY}~venue-take-1`;
  const stalePatch = writeRawBlob(
    dir,
    translationBytes({ lang: "", segs: [{ t: 10_000, text: "Stale patch written before take regeneration." }] }),
    TAPE_FILE_TYPE,
  );
  await put(CITY, citySigner, ArchiveTranslations.type, "stale-gap", {
    take: venueTakeRef,
    lang: "",
    file: stalePatch.cidStr,
    size: stalePatch.size,
    blob: stalePatch.ref,
  });

  await put(CITY, citySigner, "tape/take", "venue-take-1", {
    event: eventRef,
    title: "Studio Recording",
    start,
    end,
    mime: "audio/ogg",
    parts: [{ n: 0, t0: 0, dur: 300_000, lv: "", mime: "audio/ogg", file: audio.cidStr, size: audio.size, blob: audio.ref }],
  });

  const beforeFresh = await recapCandidates({ storage, city: CITY, is, now: now(), delay: 0, since: 0, manual: true, review: true });
  expect(beforeFresh?.items[0]?.status).toBe("transcribe");

  const freshPatch = writeRawBlob(
    dir,
    translationBytes({ lang: "", segs: [{ t: 20_000, text: "Fresh city transcription of studio recording." }] }),
    TAPE_FILE_TYPE,
  );
  await put(CITY, citySigner, ArchiveTranslations.type, "fresh-gap", {
    take: venueTakeRef,
    lang: "",
    file: freshPatch.cidStr,
    size: freshPatch.size,
    blob: freshPatch.ref,
  });

  const ready = await nextRecap({ storage, city: CITY, is, now: now(), delay: 0, since: 0, manual: true, review: true, history: [] });
  expect(ready?.source.transcript).toBeUndefined();
  expect(ready?.source.transcriptPatches).toEqual([freshPatch.cidStr]);
  expect(ready?.source.audio).toBeUndefined();
  expect(ready?.material).toContain("Fresh city transcription of studio recording.");
  expect(ready?.material).not.toContain("Stale patch written before take regeneration.");
});
