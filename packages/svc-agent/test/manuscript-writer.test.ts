import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cleanManuscript, fromUtf8, isManuscript, transcriptBytes, utf8 } from "@pol/app-kit";
import { deliver, Storage as HostStorage, type Stat, staticKeys } from "@pol/host";
import {
  bodyCid,
  Cid,
  createGenesis,
  decode,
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
import { afterEach, describe, expect, test } from "vitest";
import type { CityRecordSigner } from "../src/city-pass.ts";
import { type ManuscriptModelMessage, ManuscriptWriterScheduler } from "../src/manuscript-writer.ts";

describe("ManuscriptWriterScheduler host-side automatic manuscript authoring", () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  function writeRawBlob(root: string, bytes: Uint8Array): { readonly cid: string; readonly size: number } {
    const cid = Cid.of(RAW, bytes);
    const target = join(root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
    mkdirSync(dirname(target), { recursive: true });
    const tmp = `${target}.tmp`;
    writeFileSync(tmp, bytes);
    renameSync(tmp, target);
    return { cid: cid.toString(), size: bytes.byteLength };
  }

  test("repairs structural bounds, verifies against transcript, translates bilingually, signs arc/article as city, and skips private or completed decks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pol-manuscript-writer-"));
    dirs.push(dir);
    let nowMs = 1_797_050_000_000;
    const storage = new HostStorage(dir, { now: () => nowMs });

    const citySignerKey = secretKeySigner(randomSecretKey());
    const residentSignerKey = secretKeySigner(randomSecretKey());
    const rotSecret = randomRotationSecret("p256");
    const { did: CITY } = await createGenesis({
      rotation: rotationKey("p256", rotSecret),
      zuKeys: [citySignerKey.pub],
    });
    const resRotSecret = randomRotationSecret("p256");
    const { did: RESIDENT } = await createGenesis({
      rotation: rotationKey("p256", resRotSecret),
      zuKeys: [residentSignerKey.pub],
    });
    const resolver = staticKeys({
      [CITY]: [citySignerKey.pub],
      [RESIDENT]: [residentSignerKey.pub],
    });

    const putSigned = async (
      by: string,
      signer: ReturnType<typeof secretKeySigner>,
      type: string,
      key: string,
      body: ValueMap,
    ): Promise<{ readonly stat: Stat; readonly cid?: Cid }> => {
      const held = storage.existing(by)?.atPath(type, key) ?? [];
      const { current } = resolvePath(held, storage.lookup);
      const prev = sortPrev(current.map((r) => r.cid));
      const last = held.reduce((m, r) => Math.max(m, Number(r.header.at)), Number.NEGATIVE_INFINITY);
      const bCid = bodyCid(body);
      nowMs += 10;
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
      const res = await deliver(
        { storage, keys: resolver },
        {
          recs: [signed],
          blocks: { [bCid.toString()]: body },
        },
      );
      const stat = res[cid.toString()] ?? "bad";
      return stat === "ok" ? { stat, cid } : { stat };
    };

    const citySigner: CityRecordSigner = {
      putRecord: (type, key, body) => putSigned(CITY, citySignerKey, type, key, body),
      remove: async () => ({ stat: "bad" }),
    };

    await putSigned(CITY, citySignerKey, "city/role", "res-1", {
      who: RESIDENT,
      kind: "resident",
      ok: true,
    });

    const txBytes = transcriptBytes({
      segs: [
        { t: 5_000, d: 4_000, sp: "0", text: "Testing one two, can everyone in the back hear the microphone?" },
        { t: 60_000, d: 15_000, sp: "0", text: "Chronic stress quietly erodes sleep and exercise benefits over years." },
        { t: 180_000, d: 20_000, sp: "0", text: "Heart-focused slow breathing calms the vagus nerve in two minutes." },
      ],
    });
    const txBlob = writeRawBlob(dir, txBytes);
    const slide1Blob = writeRawBlob(dir, utf8("slide-1-jpeg"));
    const slide2Blob = writeRawBlob(dir, utf8("slide-2-jpeg"));

    await putSigned(RESIDENT, residentSignerKey, "tape/take", "take-1", {
      event: "",
      title: "Calm Nervous System",
      start: nowMs,
      end: nowMs + 600_000,
      parts: [],
      text: {
        file: txBlob.cid,
        size: txBlob.size,
        blob: { $type: "blob", ref: Cid.parse(txBlob.cid), mime: "application/json", size: txBlob.size },
      },
    });

    await putSigned(RESIDENT, residentSignerKey, "arc/deck", "deck-public", {
      title: "Calm Nervous System",
      pages: 2,
      files: [
        { cid: slide1Blob.cid, type: "image/jpeg", size: slide1Blob.size, name: "s1.jpg" },
        { cid: slide2Blob.cid, type: "image/jpeg", size: slide2Blob.size, name: "s2.jpg" },
      ],
      take: `${RESIDENT}~take-1`,
    });

    await putSigned(RESIDENT, residentSignerKey, "arc/flip", `${RESIDENT}~deck-public`, {
      flips: [
        { t: 60_000, page: 1 },
        { t: 180_000, page: 2 },
      ],
      end: 600_000,
      src: "auto",
    });

    await putSigned(RESIDENT, residentSignerKey, "arc/deck", "deck-private", {
      title: "Private Notes Deck",
      pages: 2,
      files: [{ cid: slide1Blob.cid, type: "image/jpeg", size: slide1Blob.size, name: "s1.jpg" }],
      take: `${RESIDENT}~take-1`,
      private: true,
    });

    const legacyBlob = writeRawBlob(
      dir,
      utf8(JSON.stringify({ lang: "", sections: [{ slide: 1, t: 60_000, paragraphs: [{ t: 60_000, text: "Old verbatim dump." }] }] })),
    );
    await putSigned(RESIDENT, residentSignerKey, "arc/article", "legacy-orig", {
      deck: `${RESIDENT}~deck-public`,
      lang: "",
      file: legacyBlob.cid,
      size: legacyBlob.size,
    });

    const calls: ManuscriptModelMessage[][] = [];
    const writer = new ManuscriptWriterScheduler({
      city: CITY,
      storage,
      citySigner,
      keepBlob: (bytes) => writeRawBlob(dir, bytes),
      hasModelBackend: () => true,
      is: (asker, who) => who === "anyone" || asker === RESIDENT,
      now: () => nowMs,
      callModel: async (messages) => {
        calls.push([...messages]);
        const sys = messages[0]?.content ?? "";
        const lastUser = messages.at(-1)?.content ?? "";

        if (lastUser.includes("Fix every validation issue below")) {
          return {
            tokens: 120,
            text: [
              "# Calm the Nervous System Before Stacking Habits",
              "",
              "Chronic stress undermines sleep and exercise unless the nervous system settles first.",
              "",
              "## How Stress Erodes Habits @01:00 #1",
              "",
              "[01:00] **Unchecked daily stress acts like a stuck accelerator.** Years of elevated stress blunt recovery.",
              "",
              "![How chronic stress blunts recovery](slide:1)",
              "",
              "## Two-Minute Vagus Reset @03:00 #2",
              "",
              "1. [03:00] Focus attention on the chest and slow breathing.",
              "",
              "*For general wellness discussion only, not medical advice.*",
            ].join("\n"),
          };
        }

        if (sys.includes("Translate the approved manuscript Markdown")) {
          return {
            tokens: 140,
            text: [
              "# 先稳住神经系统，好习惯才起作用",
              "",
              "如果不先让神经系统平静下来，长期压力会在背后抵消睡眠与运动的效果。",
              "",
              "## 压力如何消耗恢复力 @01:00 #1",
              "",
              "[01:00] **长期不处理的日常压力就像踩死油门。** 多年的紧绷会削弱身体恢复。",
              "",
              "![长期压力如何削弱身体恢复](slide:1)",
              "",
              "## 两分钟迷走神经放松 @03:00 #2",
              "",
              "1. [03:00] 把注意力放在胸口并放慢呼吸。",
              "",
              "*仅供健康交流参考，不构成医疗建议。*",
            ].join("\n"),
          };
        }

        if (sys.includes("fact-checking copy editor")) {
          return {
            tokens: 110,
            text: [
              "# Calm the Nervous System Before Stacking Habits",
              "",
              "Chronic stress undermines sleep and exercise unless the nervous system settles first.",
              "",
              "## How Stress Erodes Habits @01:00 #1",
              "",
              "[01:00] **Unchecked daily stress acts like a stuck accelerator.** According to the speaker, persistent stress blunts recovery.",
              "",
              "![How chronic stress blunts recovery](slide:1)",
              "",
              "## Two-Minute Vagus Reset @03:00 #2",
              "",
              "1. [03:00] Focus attention on the chest and slow breathing for two minutes.",
              "",
              "*For general wellness discussion only, not medical advice.*",
            ].join("\n"),
          };
        }

        return {
          tokens: 100,
          text: [
            "# Out of Bounds First Draft",
            "",
            "Lead paragraph.",
            "",
            "## Bad Slide Number @01:00 #99",
            "",
            "[01:00] Draft pointing to slide 99 on a 2-slide deck.",
          ].join("\n"),
        };
      },
    });

    const firstCount = await writer.runOnce();
    expect(firstCount).toBe(1);
    expect(calls).toHaveLength(4);

    const cityStore = storage.existing(CITY);
    const cityArticles = cityStore?.select({ type: "arc/article", to: CITY }) ?? [];
    expect(cityArticles).toHaveLength(2);

    const byLang = new Map<string, ValueMap>();
    for (const row of cityArticles) {
      if (!row.header.body) continue;
      const rawBody = cityStore?.getBody(row.header.body);
      if (!rawBody) continue;
      const body = decode(rawBody) as ValueMap;
      expect(body.deck).toBe(`${RESIDENT}~deck-public`);
      byLang.set(String(body.lang), body);
    }

    expect([...byLang.keys()].sort()).toEqual(["", "zh-Hans"]);

    const origCid = Cid.parse(String(byLang.get("")?.file));
    const zhCid = Cid.parse(String(byLang.get("zh-Hans")?.file));
    const origJson = fromUtf8(
      new Uint8Array(
        await import("node:fs").then((fs) => fs.readFileSync(join(dir, "blobs", toHex(origCid.digest.subarray(0, 1)), origCid.toString()))),
      ),
    );
    const zhJson = fromUtf8(
      new Uint8Array(
        await import("node:fs").then((fs) => fs.readFileSync(join(dir, "blobs", toHex(zhCid.digest.subarray(0, 1)), zhCid.toString()))),
      ),
    );
    const parsedOrig = cleanManuscript(JSON.parse(origJson ?? "{}"), 2);
    const parsedZh = cleanManuscript(JSON.parse(zhJson ?? "{}"), 2);
    expect(parsedOrig && isManuscript(parsedOrig)).toBe(true);
    expect(parsedZh && isManuscript(parsedZh)).toBe(true);
    expect(parsedOrig?.title).toBe("Calm the Nervous System Before Stacking Habits");
    expect(parsedZh?.title).toBe("先稳住神经系统，好习惯才起作用");

    const secondCount = await writer.runOnce();
    expect(secondCount).toBe(0);
    expect(calls).toHaveLength(4);

    writer.dispose();
    storage.close();
  });
});
