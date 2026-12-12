import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cleanManuscript, fromUtf8, isManuscript, transcriptBytes, utf8 } from "@pol/app-kit";
import { deliver, Storage as HostStorage, type Stat, staticKeys } from "@pol/host";
import { KeyState, memoryLimits, memoryQuota, Quota, QuotaLedger } from "@pol/svc-kit";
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
import { describe, expect, onTestFinished, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import type { CityRecordSigner } from "../src/city-pass.ts";
import { type ManuscriptModelMessage, ManuscriptWriterScheduler } from "../src/manuscript-writer.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { ToolRegistry } from "../src/tools.ts";

describe("ManuscriptWriterScheduler host-side automatic manuscript authoring", () => {
  function writeRawBlob(root: string, bytes: Uint8Array): { readonly cid: string; readonly size: number } {
    const cid = Cid.of(RAW, bytes);
    const target = join(root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
    mkdirSync(dirname(target), { recursive: true });
    const tmp = `${target}.tmp`;
    writeFileSync(tmp, bytes);
    renameSync(tmp, target);
    return { cid: cid.toString(), size: bytes.byteLength };
  }

  async function signedCity() {
    const dir = mkdtempSync(join(tmpdir(), "pol-manuscript-writer-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    let nowMs = 1_797_050_000_000;
    const storage = new HostStorage(dir, { now: () => nowMs });
    const dbPath = agentDbPath(dir);
    const openStore = () => {
      const store = new AgentStore(dbPath);
      onTestFinished(() => store.close());
      return store;
    };
    onTestFinished(() => storage.close());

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

    return {
      dir,
      CITY,
      RESIDENT,
      storage,
      openStore,
      citySigner,
      now: () => nowMs,
      advance: (ms: number) => {
        nowMs += ms;
      },
      put: (type: string, key: string, body: ValueMap) => putSigned(RESIDENT, residentSignerKey, type, key, body),
    };
  }

  test("repairs structural bounds, verifies against transcript, translates bilingually, signs arc/article as city, and skips private or completed decks", async () => {
    const { dir, CITY, RESIDENT, storage, openStore, citySigner, now, put } = await signedCity();
    const nowMs = now();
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

    await put("tape/take", "take-1", {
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

    await put("arc/deck", "deck-public", {
      title: "Calm Nervous System",
      pages: 2,
      files: [
        { cid: slide1Blob.cid, type: "image/jpeg", size: slide1Blob.size, name: "s1.jpg" },
        { cid: slide2Blob.cid, type: "image/jpeg", size: slide2Blob.size, name: "s2.jpg" },
      ],
      take: `${RESIDENT}~take-1`,
    });

    await put("arc/flip", `${RESIDENT}~deck-public`, {
      flips: [
        { t: 60_000, page: 1 },
        { t: 180_000, page: 2 },
      ],
      end: 600_000,
      src: "auto",
    });

    await put("arc/deck", "deck-private", {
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
    await put("arc/article", "legacy-orig", {
      deck: `${RESIDENT}~deck-public`,
      lang: "",
      file: legacyBlob.cid,
      size: legacyBlob.size,
    });

    const calls: ManuscriptModelMessage[][] = [];
    const writer = new ManuscriptWriterScheduler({
      city: CITY,
      store: openStore(),
      storage,
      citySigner,
      keepBlob: (bytes) => writeRawBlob(dir, bytes),
      hasModelBackend: () => true,
      is: (asker, who) => who === "anyone" || asker === RESIDENT,
      now,
      callModel: async (messages) => {
        calls.push([...messages]);
        const sys = messages[0]?.content ?? "";
        const lastUser = messages.at(-1)?.content ?? "";

        if (lastUser.includes("Fix every validation issue below")) {
          return {
            cut: false,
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
            cut: false,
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
            cut: false,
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
          cut: false,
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
  });

  async function lectureFixture() {
    const city = await signedCity();
    const { dir, CITY, RESIDENT, storage, citySigner, now, put } = city;
    const nowMs = now();
    const initialTranscript = {
      segs: [
        {
          t: 30_000,
          d: 10_000,
          sp: "0",
          text: "In the first part I want to walk through how chronic stress raises cortisol and inflammation.",
        },
        {
          t: 180_000,
          d: 10_000,
          sp: "0",
          text: "In the second part let us practice heart-focused rhythmic breathing and measure vagal recovery.",
        },
        { t: 360_000, d: 10_000, sp: "0", text: "In the third part we pair morning anchors with evening gratitude before sleep." },
      ],
    };

    const s1 = writeRawBlob(dir, utf8("s1"));
    const s2 = writeRawBlob(dir, utf8("s2"));
    const s3 = writeRawBlob(dir, utf8("s3"));

    const setTranscript = async (segs: typeof initialTranscript.segs) => {
      const txBlob = writeRawBlob(dir, transcriptBytes({ segs }));
      return put("tape/take", "take-long", {
        event: "",
        title: "Long Lecture",
        start: nowMs,
        end: nowMs + 600_000,
        parts: [],
        text: {
          file: txBlob.cid,
          size: txBlob.size,
          blob: { $type: "blob", ref: Cid.parse(txBlob.cid), mime: "application/json", size: txBlob.size },
        },
      });
    };
    await setTranscript(initialTranscript.segs);

    await put("arc/deck", "deck-long", {
      title: "Long Lecture",
      pages: 3,
      files: [
        { cid: s1.cid, type: "image/jpeg", size: s1.size, name: "s1.jpg" },
        { cid: s2.cid, type: "image/jpeg", size: s2.size, name: "s2.jpg" },
        { cid: s3.cid, type: "image/jpeg", size: s3.size, name: "s3.jpg" },
      ],
      take: `${RESIDENT}~take-long`,
    });

    await put("arc/flip", `${RESIDENT}~deck-long`, {
      flips: [
        { t: 30_000, page: 1 },
        { t: 180_000, page: 2 },
        { t: 360_000, page: 3 },
      ],
      end: 600_000,
      src: "hand",
    });

    const reply = async (messages: readonly { content: string }[]) => {
      const sys = messages[0]?.content ?? "";
      const user = messages.at(-1)?.content ?? "";
      if (sys.includes("Translate the approved manuscript Markdown")) {
        return {
          cut: false,
          tokens: 200,
          text: [
            "# 神经系统调节完整讲稿",
            "",
            "这是一份保留讲者完整逻辑与全部关键幻灯片的整理稿。",
            "",
            "## 第一部分：压力如何转化为炎症 @00:30 #1",
            "",
            "[00:30] 我先带大家看慢性压力如何持续推高皮质醇与低度炎症。",
            "",
            "![慢性压力与炎症机制](slide:1)",
            "",
            "## 第二部分：心脏节律呼吸练习 @03:00 #2",
            "",
            "[03:00] 接下来我们一起练习以心脏为中心的慢呼吸。",
            "",
            "![心脏相干节律对比](slide:2)",
            "",
            "## 第三部分：晨间锚点与睡前收尾 @06:00 #3",
            "",
            "[06:00] 最后把晨间练习与睡前感恩结合到日常节奏里。",
            "",
            "![每日三项练习卡片](slide:3)",
          ].join("\n"),
        };
      }
      if (user.includes("part 1 of")) {
        return {
          cut: false,
          tokens: 150,
          text: [
            "# Full Nervous System Regulation Lecture",
            "",
            "A complete first-person edited lecture preserving every argument and slide.",
            "",
            "## Part One: How Stress Becomes Inflammation @00:30 #1",
            "",
            "[00:30] I want to start by walking through how chronic stress keeps cortisol and low-grade inflammation elevated.",
            "",
            "![Chronic stress and inflammation pathway](slide:1)",
          ].join("\n"),
        };
      }
      if (user.includes("part 2 of")) {
        return {
          cut: false,
          tokens: 150,
          text: [
            "## Part Two: Heart-Focused Breathing Practice @03:00 #2",
            "",
            "[03:00] Next let us practice heart-focused rhythmic breathing and observe vagal recovery.",
            "",
            "![Duplicate slide one should be filtered](slide:1)",
            "",
            "![Stressed versus coherent heart rhythm](slide:2)",
          ].join("\n"),
        };
      }
      return {
        cut: false,
        tokens: 150,
        text: [
          "## Part Three: Morning Anchor and Evening Close @06:00 #3",
          "",
          "[06:00] Finally we pair morning anchors with evening gratitude before sleep.",
          "",
          "![Three simple daily practices](slide:3)",
        ].join("\n"),
      };
    };
    const options = {
      city: CITY,
      storage,
      citySigner,
      keepBlob: (bytes: Uint8Array) => writeRawBlob(dir, bytes),
      hasModelBackend: () => true,
      is: (asker: string | undefined, who: string) => who === "anyone" || asker === RESIDENT,
      now,
      chunkChars: 110,
      callModel: reply,
    };
    const start = (overrides: Partial<ConstructorParameters<typeof ManuscriptWriterScheduler>[0]> = {}) => {
      const store = city.openStore();
      const writer = new ManuscriptWriterScheduler({ ...options, store, ...overrides });
      const dispose = () => {
        writer.dispose();
        store.close();
      };
      onTestFinished(dispose);
      return { writer, dispose };
    };
    const articles = () => storage.existing(CITY)?.select({ type: "arc/article", to: CITY }) ?? [];
    return {
      ...city,
      reply,
      start,
      options,
      articles,
      setTranscript,
      segs: initialTranscript.segs,
      deck: `${RESIDENT}~deck-long`,
      slide: Cid.parse(s2.cid),
    };
  }

  test("authors long talks across multiple transcript chunks with full slide figures and deduplicates repeated slides", async () => {
    const { start, storage, CITY, dir } = await lectureFixture();
    const { writer } = start();
    const count = await writer.runOnce();
    expect(count).toBe(1);

    const cityStore = storage.existing(CITY);
    const cityArticles = cityStore?.select({ type: "arc/article", to: CITY }) ?? [];
    const origRec = cityArticles
      .map((r) => (r.header.body ? decode(cityStore?.getBody(r.header.body) ?? new Uint8Array()) : {}) as ValueMap)
      .find((b) => b.lang === "");
    const origCid = Cid.parse(String(origRec?.file));
    const origJson = fromUtf8(
      new Uint8Array(
        await import("node:fs").then((fs) => fs.readFileSync(join(dir, "blobs", toHex(origCid.digest.subarray(0, 1)), origCid.toString()))),
      ),
    );
    const parsedOrig = cleanManuscript(JSON.parse(origJson ?? "{}"), 3);
    expect(parsedOrig?.sections).toHaveLength(3);
    const figures = parsedOrig?.sections.flatMap((s) => s.paragraphs.filter((p) => p.kind === "figure").map((p) => p.slide));
    expect(figures).toEqual([1, 2, 3]);

    writer.dispose();
  });

  function stageOf(messages: readonly { content: string }[]): string {
    return /part (\d+) of/.exec(messages[0]?.content ?? "")?.[1] ?? "translation";
  }

  test.each([0, 2])("recovers from %i failures on part three without replaying accepted sections", async (failures) => {
    const fixture = await lectureFixture();
    const calls: string[] = [];
    let remaining = failures;
    const callModel = async (messages: readonly ManuscriptModelMessage[]) => {
      const stage = stageOf(messages);
      calls.push(stage);
      if (stage === "3" && remaining-- > 0) throw new Error("service unavailable");
      return fixture.reply(messages);
    };
    let active = fixture.start({ callModel });
    if (failures) {
      expect(await active.writer.runOnce()).toBe(0);
      expect(await active.writer.runOnce()).toBe(0);
      expect(fixture.articles()).toHaveLength(0);
      active.dispose();
      active = fixture.start({ callModel });
      fixture.advance(600_001);
    }
    expect(await active.writer.runOnce()).toBe(1);
    active.dispose();
    expect(await fixture.start({ callModel }).writer.runOnce()).toBe(0);
    expect(calls).toEqual(failures ? ["1", "2", "3", "3", "3", "translation"] : ["1", "2", "3", "translation"]);
    expect(fixture.articles()).toHaveLength(2);
  });

  test("preserves retry cooldown on restart and invalidates changed source while retaining unaffected parts", async () => {
    const fixture = await lectureFixture();
    const calls: string[] = [];
    const callModel = async (messages: readonly ManuscriptModelMessage[]) => {
      calls.push(stageOf(messages));
      if (stageOf(messages) === "3" && !messages[1]?.content.includes("corrected")) throw new Error("offline");
      return fixture.reply(messages);
    };
    const first = fixture.start({ callModel });
    await first.writer.runOnce();
    await first.writer.runOnce();
    first.dispose();
    const next = fixture.start({ callModel });
    const before = calls.length;
    expect(await next.writer.runOnce()).toBe(0);
    expect(calls).toHaveLength(before);
    await fixture.setTranscript(fixture.segs.map((seg, i) => (i === 2 ? { ...seg, text: "The corrected last paragraph." } : seg)));
    expect(await next.writer.runOnce()).toBe(1);
    expect(calls).toEqual(["1", "2", "3", "3", "3", "translation"]);
  });

  test.each(["1", "translation"])("never signs a parseable but truncated reply at %s", async (stage) => {
    const fixture = await lectureFixture();
    const { writer } = fixture.start({
      callModel: async (messages) => ({
        ...(await fixture.reply(messages)),
        cut: stageOf(messages) === stage,
      }),
    });
    expect(await writer.runOnce()).toBe(0);
    expect(fixture.articles()).toHaveLength(0);
  });

  test("rejects missing translated figures and retries only the translation on restart", async () => {
    const fixture = await lectureFixture();
    const calls: string[] = [];
    let translated = false;
    const callModel = async (messages: readonly ManuscriptModelMessage[]) => {
      const stage = stageOf(messages);
      calls.push(stage);
      const answer = await fixture.reply(messages);
      return stage !== "translation" || translated ? answer : { ...answer, text: answer.text.replace(/!\[.*?\]\(slide:2\)/, "") };
    };
    const first = fixture.start({ callModel });
    expect(await first.writer.runOnce()).toBe(0);
    expect(fixture.articles()).toHaveLength(0);
    first.dispose();
    translated = true;
    expect(await fixture.start({ callModel }).writer.runOnce()).toBe(1);
    expect(calls.slice(0, 3)).toEqual(["1", "2", "3"]);
    expect(calls.slice(3).every((stage) => stage === "translation")).toBe(true);
  });

  test("checks slide blobs before sending any request", async () => {
    const fixture = await lectureFixture();
    const slidePath = join(fixture.dir, "blobs", toHex(fixture.slide.digest.subarray(0, 1)), fixture.slide.toString());
    renameSync(slidePath, `${slidePath}.unavailable`);
    let requests = 0;
    const { writer } = fixture.start({
      callModel: async (messages) => {
        requests++;
        return fixture.reply(messages);
      },
    });
    expect(await writer.runOnce()).toBe(0);
    expect(requests).toBe(0);
    renameSync(`${slidePath}.unavailable`, slidePath);
    expect(await writer.runOnce()).toBe(1);
    expect(requests).toBe(4);
  });

  test.each(["dispose", "disable", "hide"])("ignores late model callbacks after %s", async (change) => {
    const fixture = await lectureFixture();
    let requests = 0;
    let enabled = true;
    const active = fixture.start({
      hasModelBackend: () => enabled,
      callModel: async (messages) => {
        requests++;
        if (change === "dispose") active.dispose();
        if (change === "disable") enabled = false;
        if (change === "hide") await fixture.put("arc/mark", fixture.deck, { to: "hide" });
        return fixture.reply(messages);
      },
    });
    expect(await active.writer.runOnce()).toBe(0);
    expect(requests).toBe(1);
    expect(fixture.articles()).toHaveLength(0);
  });

  test("uses one claim across concurrent schedulers and recovers an applied write after a lost response", async () => {
    const fixture = await lectureFixture();
    let requests = 0;
    let writes = 0;
    const callModel = async (messages: readonly ManuscriptModelMessage[]) => {
      requests++;
      return fixture.reply(messages);
    };
    const citySigner: CityRecordSigner = {
      ...fixture.citySigner,
      putRecord: async (type, key, body) => {
        const receipt = await fixture.citySigner.putRecord(type, key, body);
        if (++writes === 1) throw new Error("response lost");
        return receipt;
      },
    };
    const { writer } = fixture.start({ callModel, citySigner });
    const second = fixture.start({ callModel, citySigner });
    await Promise.all([writer.runOnce(), second.writer.runOnce()]);
    expect(requests).toBe(4);
    expect(fixture.articles()).toHaveLength(1);
    second.dispose();
    expect(await fixture.start({ callModel, citySigner }).writer.runOnce()).toBe(1);
    expect(requests).toBe(4);
    expect(writes).toBe(2);
    expect(fixture.articles()).toHaveLength(2);
  });

  test("carries every character through a very long line, including its final partial chunk", async () => {
    const fixture = await lectureFixture();
    const input = `${"A".repeat(11_985)}🤝${"B".repeat(348_015)}LAST-WORD`;
    await fixture.setTranscript([{ t: 30_000, d: 10_000, sp: "0", text: input }]);
    const parts: string[] = [];
    const { writer } = fixture.start({
      chunkChars: 12_000,
      callModel: async (messages) => {
        const prompt = messages[1]?.content ?? "";
        const chunk = /Timestamped transcript.*:\n<<<\n([\s\S]*?)\n>>>/.exec(prompt)?.[1];
        if (chunk === undefined) {
          const md = /<<<\n([\s\S]*?)\n>>>/.exec(prompt)?.[1] ?? "";
          return {
            cut: false,
            tokens: 10,
            text: md
              .replace("Full talk", "完整讲稿")
              .replace("An introduction.", "前言。")
              .replaceAll("Chapter", "章节")
              .replaceAll("Paragraph", "段落"),
          };
        }
        parts.push(chunk);
        const first = parts.length === 1 ? "# Full talk\n\nAn introduction.\n\n" : "";
        return {
          cut: false,
          tokens: 10,
          text: `${first}## Chapter ${parts.length} @00:30 #1\n\n[00:30] Paragraph ${parts.length}.`,
        };
      },
    });
    expect(await writer.runOnce()).toBe(1);
    expect(parts.length).toBeGreaterThan(30);
    expect(parts.every((part) => part.length <= 12_000 && Buffer.from(part).toString() === part)).toBe(true);
    expect(parts.join("").endsWith(input)).toBe(true);
    expect(fixture.articles()).toHaveLength(2);
  });

  test("persists successful translation batches and retries only the missing batch", async () => {
    const fixture = await lectureFixture();
    const purposes: string[] = [];
    let fail = true;
    const options = {
      chunkChars: 12_000,
      callModel: async (messages: readonly ManuscriptModelMessage[], _max: number, purpose: string) => {
        purposes.push(purpose);
        const translated = purpose === "translation";
        const second = translated && !messages[1]?.content.includes("# Article");
        if (second && fail) throw new Error("offline");
        const header = second ? "" : translated ? "# 文章\n\n前言。\n\n" : "# Article\n\nLead.\n\n";
        const sections = Array.from({ length: 5 }, (_, i) =>
          translated ? `## 第${i}节 @0${i}:00 #1\n\n[0${i}:00] 内容。` : `## Part ${i} @0${i}:00 #1\n\n[0${i}:00] Body.`,
        );
        const selected = !translated ? sections : second ? sections.slice(4) : sections.slice(0, 4);
        return { cut: false, tokens: 100, text: header + selected.join("\n\n") };
      },
    };
    const first = fixture.start(options);
    expect(await first.writer.runOnce()).toBe(0);
    first.dispose();
    expect(fixture.articles()).toHaveLength(0);
    fail = false;
    expect(await fixture.start(options).writer.runOnce()).toBe(1);
    expect(purposes).toEqual(["writing", "verification", "translation", "translation", "translation"]);
    expect(fixture.articles()).toHaveLength(2);
  });

  test("coalesces simultaneous triggers even when a request fails", async () => {
    const fixture = await lectureFixture();
    let requests = 0;
    const { writer } = fixture.start({
      callModel: async () => {
        requests++;
        throw new Error("offline");
      },
    });
    await Promise.all([writer.runOnce(), writer.runOnce(), writer.runOnce()]);
    expect(requests).toBe(1);
    expect(fixture.articles()).toHaveLength(0);
  });

  test("ignores a superseded worker after its lease expires", async () => {
    const fixture = await lectureFixture();
    const replacement = fixture.start();
    let lateRequests = 0;
    let completed = 0;
    const { writer } = fixture.start({
      callModel: async (messages) => {
        lateRequests++;
        fixture.advance(600_001);
        completed = await replacement.writer.runOnce();
        return fixture.reply(messages);
      },
    });
    expect(await writer.runOnce()).toBe(0);
    expect(completed).toBe(1);
    expect(lateRequests).toBe(1);
    expect(fixture.articles()).toHaveLength(2);
  });

  test.each(["busy", "unknown"])("reconciles %s publication without paying for the same text again", async (failure) => {
    const fixture = await lectureFixture();
    let requests = 0;
    let writes = 0;
    const options = {
      callModel: async (messages: readonly ManuscriptModelMessage[]) => {
        requests++;
        return fixture.reply(messages);
      },
      citySigner: {
        ...fixture.citySigner,
        putRecord: async (type: string, key: string, body: ValueMap) => {
          if (++writes === 1) {
            if (failure === "busy") return { stat: "busy" };
            throw new Error("No receipt");
          }
          return fixture.citySigner.putRecord(type, key, body);
        },
      },
    };
    const first = fixture.start(options);
    expect(await first.writer.runOnce()).toBe(0);
    first.dispose();
    const retried = await fixture.start(options).writer.runOnce();
    expect(retried).toBe(failure === "busy" ? 1 : 0);
    expect(writes).toBe(failure === "busy" ? 3 : 1);
    expect(requests).toBe(4);
    expect(fixture.articles()).toHaveLength(failure === "busy" ? 2 : 0);
  });

  test.each(["length", "tool", "parser limit", "chapter order"])("rejects incomplete output on %s", async (failure) => {
    const fixture = await lectureFixture();
    const { writer } = fixture.start({
      callModel: async (messages) => {
        const answer = await fixture.reply(messages);
        if (failure === "length") return { ...answer, stopReason: "length" };
        if (failure === "tool") return { ...answer, calls: [{}] };
        if (failure === "parser limit") return { ...answer, text: answer.text.replace("I want to start", "A".repeat(4200)) };
        return { ...answer, text: answer.text.replaceAll("03:00", "00:01") };
      },
    });
    expect(await writer.runOnce()).toBe(0);
    expect(fixture.articles()).toHaveLength(0);
    expect(await fixture.start().writer.runOnce()).toBe(1);
  });

  test.each(["city account", "city total", "after first section", "truncated", "AI account"])(
    "agent provider gates and accounts for automated work with %s",
    async (scenario) => {
      const fixture = await lectureFixture();
      await fixture.setTranscript(fixture.segs.map((seg) => ({ ...seg, text: seg.text.repeat(90) })));
      const cfg = Config({ tokensPerDay: 1_000_000, cityTokensPerDay: scenario === "city account" ? 2_000_000 : 1_000_000 });
      const quota =
        scenario === "AI account"
          ? new Quota({
              ledger: new QuotaLedger(":memory:"),
              limits: memoryLimits(),
              now: fixture.now,
              ai: { city: fixture.CITY, roles: () => [], aliases: () => new Map() },
            })
          : memoryQuota(fixture.now);
      quota.ai?.configure({ key: fixture.CITY, amount: 0, by: fixture.RESIDENT, revision: 0 });
      onTestFinished(() => quota.ledger.close());
      const { meter } = quota.register(agentMeter(cfg));
      if (scenario === "city account") meter.add(fixture.CITY, 1_000_000);
      if (scenario === "city total") meter.add(fixture.RESIDENT, 1_000_000);
      if (scenario === "after first section") meter.add(fixture.RESIDENT, 1_000_000 - 150);
      const calls: string[] = [];
      const callers: string[] = [];
      const { runner, manuscripts } = agentProvider({
        ...fixture.options,
        config: cfg,
        store: fixture.openStore(),
        tools: new ToolRegistry(),
        keys: new KeyState("scripted"),
        getSandbox: () => undefined,
        getPublicGateUrl: () => undefined,
        meter,
        ...(quota.ai ? { ledger: quota.ai } : {}),
        completer: {
          model: "fixture",
          provider: "fixture",
          chat: async (req) => {
            calls.push(stageOf(req.messages));
            callers.push(req.user);
            return { ...(await fixture.reply(req.messages)), model: "fixture", cut: scenario === "truncated" && calls.length === 1 };
          },
        },
      });
      onTestFinished(() => runner.dispose());
      expect(await manuscripts.runOnce()).toBe(0);
      expect(fixture.articles()).toHaveLength(0);
      expect(calls).toEqual(scenario === "after first section" || scenario === "truncated" ? ["1"] : []);
      if (scenario !== "truncated") {
        expect(await manuscripts.runOnce()).toBe(0);
        quota.reset(fixture.RESIDENT);
        quota.reset(fixture.CITY);
        quota.ai?.configure({ key: fixture.CITY, amount: 10_000_000, by: fixture.RESIDENT, revision: 1 });
      }
      expect(await manuscripts.runOnce()).toBe(1);
      expect(calls).toEqual(scenario === "truncated" ? ["1", "1", "2", "3", "translation"] : ["1", "2", "3", "translation"]);
      expect(callers.every((did) => did === fixture.CITY)).toBe(true);
      if (quota.ai) {
        const rows = quota.ai.history(fixture.CITY).items;
        expect(rows.map((x) => x.purpose)).toEqual(["translation", "writing", "writing", "writing"]);
        expect(new Set(rows.map((x) => x.task)).size).toBe(1);
        expect(rows[0]?.task).toBeTruthy();
        expect(quota.ai.totals(fixture.RESIDENT).used).toBe(0);
        expect(quota.ai.totals(fixture.CITY).spent).toBeGreaterThan(0);
        expect(quota.overview().monthMicros).toBe(quota.ai.totals().spent);
      }
      expect(meter.used(fixture.CITY)).toBe(scenario === "after first section" ? 500 : scenario === "truncated" ? 800 : 650);
      expect(fixture.articles()).toHaveLength(2);
    },
  );
});
