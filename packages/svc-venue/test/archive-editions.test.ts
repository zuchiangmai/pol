import {
  ArchiveCredits,
  ArchiveTranslations,
  archiveCreatorKey,
  cleanManuscript,
  DEFAULT_EDITION_LANGS,
  DeckArticles,
  DeckFlips,
  DeckMaterials,
  Edits,
  Events,
  FileMaterials,
  fromUtf8,
  type Manuscript,
  Marks,
  readTranscript,
  readTranslation,
  Takes,
  transcriptBytes,
  translationBytes,
  utf8,
} from "@pol/app-kit/kinds";
import { describe, expect, test, vi } from "vitest";
import { fold, visible } from "../../../market/archive/src/fold.ts";
import { resolveBlockId } from "../../../market/archive/src/routes.ts";
import {
  collectEventConnections,
  collectHiddenKeys,
  collectMarksByKey,
  publicSlideState,
  selectRecords,
  sha256Hex,
} from "../src/archive-editions.ts";
import { manuscriptToTraditionalChinese, toTraditionalChinese } from "../src/index.ts";
import { boardFixture, setupHarness } from "./board-fixture.ts";
import { publicReplayFixture } from "./public-replay.ts";

describe("Decision 0212 svc-venue 14-language editions, 0-LLM zh-Hant, gap repair, and single-Slides auto-attach", () => {
  test("toTraditionalChinese and manuscriptToTraditionalChinese convert Simplified Chinese deterministically with preserved bold marks", () => {
    expect(toTraditionalChinese("签名与标签数据偏干")).toBe("簽名與標籤數據偏乾");
    const hans: Manuscript = {
      title: "压抑情绪如何缩短寿命",
      subtitle: "数据与签名证据",
      lead: "来自修道院长期追踪的数据与签名证据。",
      sections: [
        {
          slide: 2,
          t: 15_000,
          title: "生理压力与皮质醇",
          paragraphs: [
            {
              t: 15_000,
              text: "长期忽视情绪信号会显著抬升系统性炎症。",
              marks: [[2, 8]],
            },
            {
              t: 22_000,
              kind: "quote",
              text: "身体记得每一次沉默。",
              cite: "讲者现场总结",
            },
          ],
        },
      ],
    };
    const hant = manuscriptToTraditionalChinese(hans);
    expect(hant.title).toBe("壓抑情緒如何縮短壽命");
    expect(hant.subtitle).toContain("簽名證據");
    expect(hant.lead).toContain("簽名證據");
    const firstPara = hant.sections[0]?.paragraphs[0];
    expect(firstPara?.text).toContain("長期忽視情緒信號");
    const mark = firstPara?.marks?.[0];
    expect(mark).toBeDefined();
    if (firstPara && mark) {
      expect(firstPara.text.slice(mark[0], mark[1])).toBe(toTraditionalChinese("忽视情绪信号"));
    }
    expect(hant.sections[0]?.paragraphs[1]?.cite).toBe("講者現場總結");
  });

  test("repairs >= 60s untranscribed audio gaps via city arc/tr (lang='') and pre-translates all 14 languages with 0 LLM calls for zh-Hant while preserving human translations", async () => {
    const translateCalls: string[] = [];
    const h = await setupHarness({
      translateCalls,
      sttTokens: [{ text: "Recovered middle segment from untranched gap.", startMs: 10_000, endMs: 18_000, speaker: "1" }],
    });

    const baseTrBytes = transcriptBytes({
      segs: [
        { t: 1_000, d: 4_000, sp: "1", text: "Opening longevity thesis." },
        { t: 140_000, d: 5_000, sp: "1", text: "Closing clinical evidence." },
      ],
    });
    const baseTrBlob = h.makeBlob(baseTrBytes);
    const gapAudioBlob = h.makeBlob(new Uint8Array([1, 2, 3, 4, 5, 6]), "audio/ogg");

    const takeRef = `${h.speaker.did}~tk-gap-14`;
    const humanThBytes = translationBytes({
      lang: "th",
      segs: [
        { t: 1_000, text: "คำแปลภาษาไทยโดยมนุษย์ 1", of: "Opening longevity thesis." },
        { t: 70_000, text: "คำแปลภาษาไทยโดยมนุษย์ 2", of: "Recovered middle segment from untranched gap." },
        { t: 140_000, text: "คำแปลภาษาไทยโดยมนุษย์ 3", of: "Closing clinical evidence." },
      ],
    });
    const humanThBlob = h.makeBlob(humanThBytes);
    await h.deliver(h.speaker, ArchiveTranslations.type, "human-th", {
      take: takeRef,
      lang: "th",
      file: humanThBlob.cid.toString(),
      size: humanThBytes.byteLength,
      blob: humanThBlob.ref,
    });
    await humanThBlob.upload();

    await h.deliver(h.speaker, Takes.type, "tk-gap-14", {
      event: `${h.coordinator.did}~ev-1`,
      title: "Recording · Emotions Talk",
      start: 1_000_000,
      end: 1_180_000,
      mime: "audio/ogg",
      parts: [
        {
          n: 0,
          file: gapAudioBlob.cid.toString(),
          size: 6,
          t0: 60_000,
          dur: 70_000,
          mime: "audio/ogg",
          lv: "456",
          blob: gapAudioBlob.ref,
        },
      ],
      text: { file: baseTrBlob.cid.toString(), size: baseTrBytes.byteLength, blob: baseTrBlob.ref },
    });
    await baseTrBlob.upload();
    await gapAudioBlob.upload();

    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    expect(h.sttCalls).toHaveLength(1);
    expect(translateCalls).not.toContain("zh-Hant");
    expect(translateCalls).not.toContain("th");

    const cityTrs = h.listCityRecords(ArchiveTranslations.type);
    const gapRec = cityTrs.find((r) => r.body.lang === "");
    expect(gapRec).toBeDefined();
    const gapFileBytes = gapRec ? await h.readBlob(String(gapRec.body.file)) : undefined;
    const gapParsed = gapFileBytes ? readTranslation(gapFileBytes) : undefined;
    expect(gapParsed?.segs).toEqual([{ t: 70_000, text: "Recovered middle segment from untranched gap." }]);

    const cityTrLangs = new Set(cityTrs.map((r) => String(r.body.lang)).filter((l) => l !== ""));
    expect(cityTrLangs.has("th")).toBe(false);
    for (const code of DEFAULT_EDITION_LANGS) {
      if (code === "th") continue;
      expect(cityTrLangs.has(code)).toBe(true);
    }

    const hantRec = cityTrs.find((r) => r.body.lang === "zh-Hant");
    const hantBytes = hantRec ? await h.readBlob(String(hantRec.body.file)) : undefined;
    const hantParsed = hantBytes ? readTranslation(hantBytes) : undefined;
    expect(hantParsed?.segs).toHaveLength(3);
    expect(hantParsed?.segs[0]?.text).toContain("簡體譯文（標籤與數據）");
  });

  test("pre-translates public Recap into all 14 languages with 0 LLM calls for zh-Hant and preserves human editions", async () => {
    const translateCalls: string[] = [];
    const h = await setupHarness({ translateCalls });

    const enMs: Manuscript = {
      title: "Emotional Regulation and Longevity",
      subtitle: "Reviewing the evidence",
      lead: "Key clinical takeaways from the session.",
      sections: [
        {
          slide: 1,
          t: 1_000,
          title: "Biological Pathways",
          paragraphs: [
            { t: 1_000, text: "Chronic suppression elevates inflammatory markers.", marks: [[0, 19]] },
            { t: 1000, kind: "figure", slide: 1, alt: "Two curves", text: "" },
          ],
        },
      ],
    };
    const enBytes = utf8(JSON.stringify({ lang: "en", ...enMs }));
    const enBlob = h.makeBlob(enBytes);

    const humanJaBytes = utf8(
      JSON.stringify({
        lang: "ja",
        title: "人間が翻訳したタイトル",
        lead: "人間による要約リード。",
        sections: [{ slide: 1, t: 1_000, title: "第1章", paragraphs: [{ t: 1_000, text: "人間による本文。" }] }],
      }),
    );
    const humanJaBlob = h.makeBlob(humanJaBytes);

    await h.deliver(h.coordinator, DeckArticles.type, "recap-1:ja", {
      kind: "recap",
      work: "bolek-recap",
      title: "人間が翻訳したタイトル",
      event: `${h.coordinator.did}~ev-recap`,
      lang: "ja",
      file: humanJaBlob.cid.toString(),
      size: humanJaBytes.byteLength,
      blob: humanJaBlob.ref,
    });

    await h.deliver(h.coordinator, DeckArticles.type, "recap-1:en", {
      kind: "recap",
      work: "bolek-recap",
      title: enMs.title ?? "",
      creator: [{ name: "Original", roleName: "Speaker" }],
      agent: [{ name: "Demos", roleName: "Drafting" }],
      event: `${h.coordinator.did}~ev-recap`,
      lang: "en",
      file: enBlob.cid.toString(),
      size: enBytes.byteLength,
      blob: enBlob.ref,
    });
    await h.deliver(h.coordinator, ArchiveCredits.type, archiveCreatorKey(`${h.coordinator.did}~recap-1:en`, true), {
      credits: { creator: [{ name: "Alice", roleName: "Speaker" }], contributor: [{ name: "Desk", roleName: "Editor" }] },
    });
    await humanJaBlob.upload();
    await enBlob.upload();

    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    expect(translateCalls).not.toContain("zh-Hant");
    expect(translateCalls).not.toContain("ja");
    expect(translateCalls).not.toContain("en");

    const cityArts = h.listCityRecords(DeckArticles.type);
    const cityArtLangs = new Set(cityArts.map((r) => String(r.body.lang)));
    expect(cityArtLangs.has("ja")).toBe(false);
    expect(cityArtLangs.has("en")).toBe(false);
    for (const code of DEFAULT_EDITION_LANGS) {
      if (code === "en" || code === "ja") continue;
      expect(cityArtLangs.has(code)).toBe(true);
      const roles = code === "zh-Hant" ? ["Translation", "Script conversion"] : ["Translation"];
      expect(cityArts.find((r) => r.body.lang === code)?.body.agent).toEqual(
        roles.map((roleName) => ({ name: "Archive", roleName, operator: { type: "Organization", did: h.cityDid } })),
      );
    }

    const hantRec = cityArts.find((r) => r.body.lang === "zh-Hant");
    const hantBytes = hantRec ? await h.readBlob(String(hantRec.body.file)) : undefined;
    const hantJson = hantBytes ? cleanManuscript(JSON.parse(fromUtf8(hantBytes) ?? "{}")) : undefined;
    expect(hantRec?.body).toMatchObject({
      creator: [{ name: "Alice", roleName: "Speaker" }],
      contributor: [{ name: "Desk", roleName: "Editor" }],
    });
    expect(hantJson?.subtitle).toContain("簡體譯文（標籤與數據）");
    const paragraph = hantJson?.sections[0]?.paragraphs[0];
    expect(paragraph?.text).not.toContain("**");
    expect(paragraph?.marks?.map(([start, end]) => paragraph.text.slice(start, end))).toEqual(["Chronic suppression"]);
    expect(hantJson?.sections[0]?.paragraphs[1]).toMatchObject({
      kind: "figure",
      slide: 1,
      text: "",
      alt: expect.stringContaining("簡體譯文"),
    });
    expect(hantJson?.title).toContain("簡體譯文（標籤與數據）");
  });

  test("converts a Traditional original to Simplified without a model and replaces an edition that never left Chinese", async () => {
    const translateCalls: string[] = [];
    let strayLang: string | undefined = "de";
    const h = await setupHarness({ translateCalls, strayLang: () => strayLang });
    const bytes = utf8(
      JSON.stringify({
        lang: "zh-Hant",
        title: "將紅光劑量精準投遞到關節",
        lead: "這場講座說明劑量與組織深度的關係。",
        sections: [{ slide: 1, t: 0, title: "劑量", paragraphs: [{ t: 0, text: "穿透深度決定劑量。" }] }],
      }),
    );
    const blob = h.makeBlob(bytes);
    const original = {
      kind: "recap",
      work: "red-light",
      title: "將紅光劑量精準投遞到關節",
      event: `${h.coordinator.did}~ev-recap`,
      lang: "zh-Hant",
      file: blob.cid.toString(),
      size: bytes.byteLength,
      blob: blob.ref,
    };
    const settle = async () => {
      await h.engine.settled();
      await h.root.cities.settled();
      await h.engine.settled();
    };
    const edition = async (lang: string) => {
      const found = h.listCityRecords(DeckArticles.type).find((r) => r.body.lang === lang);
      const file = found ? await h.readBlob(String(found.body.file)) : undefined;
      return { body: found?.body, manuscript: file ? cleanManuscript(JSON.parse(fromUtf8(file) ?? "{}")) : undefined };
    };
    await h.deliver(h.coordinator, DeckArticles.type, "red-light:zh-Hant", original);
    await blob.upload();
    await settle();

    const hans = await edition("zh-Hans");
    expect(translateCalls).not.toContain("zh-Hans");
    expect(hans.manuscript?.title).toBe("将红光剂量精准投递到关节");
    expect(hans.manuscript?.sections[0]?.paragraphs[0]?.text).toBe("穿透深度决定剂量。");
    expect(hans.body?.agent).toMatchObject([{ roleName: "Script conversion" }]);
    expect((await edition("de")).manuscript?.title).toBe("模型把原文照抄了回来");
    expect((await edition("fr")).manuscript?.title).toBe("[fr] 將紅光劑量精準投遞到關節");

    strayLang = undefined;
    translateCalls.length = 0;
    await h.deliver(h.coordinator, DeckArticles.type, "red-light:zh-Hant", { ...original, about: "同一份正文" });
    await settle();
    expect(translateCalls).toContain("de");
    expect((await edition("de")).manuscript?.title).toBe("[de] 將紅光劑量精準投遞到關節");
  });

  test("translates a city article from the edition it wrote, never from its own newer translation", async () => {
    const h = await setupHarness({ translateCalls: [] });
    const publish = async (key: string, title: string, agent: readonly { name: string; roleName: string }[]) => {
      const bytes = utf8(
        JSON.stringify({ lang: "en", title, lead: title, sections: [{ slide: 1, t: 0, title, paragraphs: [{ t: 0, text: title }] }] }),
      );
      const blob = h.makeBlob(bytes);
      const stat = await h.root.cities.put(DeckArticles.type, key, {
        kind: "recap",
        work: "red-light",
        title,
        lang: "en",
        file: blob.cid.toString(),
        size: bytes.byteLength,
        blob: blob.ref,
        ...(agent.length > 0 ? { agent: agent.map((a) => ({ ...a, operator: { type: "Organization", did: h.cityDid } })) } : {}),
      });
      expect(stat).toBe("ok");
      await blob.upload();
    };
    await publish("red-light:en", "The original", []);
    await publish("copy:en", "A translation of a translation", [{ name: "Archive", roleName: "Translation" }]);
    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();
    const french = h.listCityRecords(DeckArticles.type).filter((r) => r.body.lang === "fr");
    expect(french.at(-1)?.body.title).toBe("[fr] The original");
  });

  test("puts a city original back where its own machine translation covered it", async () => {
    const translateCalls: string[] = [];
    let modelDown = true;
    const h = await setupHarness({
      translateCalls,
      onTranslate: () => {
        if (modelDown) throw new Error("model down");
      },
    });
    const work = "red-light";
    const slot = sha256Hex(`work:${work}`).slice(0, 32);
    const publish = async (key: string, lang: string, title: string, agent: readonly { name: string; roleName: string }[] = []) => {
      const bytes = utf8(
        JSON.stringify({ lang, title, lead: title, sections: [{ slide: 1, t: 0, title, paragraphs: [{ t: 0, text: title }] }] }),
      );
      const blob = h.makeBlob(bytes);
      const stat = await h.root.cities.put(DeckArticles.type, key, {
        kind: "recap",
        work,
        title,
        lang,
        file: blob.cid.toString(),
        size: bytes.byteLength,
        blob: blob.ref,
        ...(agent.length > 0 ? { agent: agent.map((a) => ({ ...a, operator: { type: "Organization", did: h.cityDid } })) } : {}),
      });
      expect(stat).toBe("ok");
      return blob;
    };
    const settle = async () => {
      await h.engine.settled();
      await h.root.cities.settled();
      await h.engine.settled();
    };
    const at = (key: string) => h.listCityRecords(DeckArticles.type).find((r) => r.key === key)?.body;
    const machine = [{ name: "Archive", roleName: "Translation" }];
    const originals = [
      await publish(`${work}:zh-Hans`, "zh-Hans", "红光的剂量边界"),
      await publish(`${work}:en`, "en", "Dosing red light"),
    ];
    const covers = [
      await publish(`${slot}:en`, "en", "Delivering red light", machine),
      await publish(`${slot}:zh-Hans`, "zh-Hans", "將紅光劑量精準投遞到關節", machine),
    ];
    for (const blob of [...covers, ...originals]) await blob.upload();
    await settle();
    modelDown = false;
    translateCalls.length = 0;
    await h.deliver(h.coordinator, Marks.type, `${h.cityDid}~first`, { to: "open" });
    await settle();

    expect(at(`${slot}:zh-Hans`)).toEqual(at(`${work}:zh-Hans`));
    expect(at(`${slot}:en`)).toEqual(at(`${work}:en`));
    expect(at(`${work}:zh-Hans`)?.title).toBe("红光的剂量边界");
    expect(translateCalls).not.toContain("zh-Hans");
    expect(translateCalls).not.toContain("en");
    expect(at(`${slot}:zh-Hant`)?.title).toBe("紅光的劑量邊界");
    expect(at(`${slot}:zh-Hant`)?.agent).toMatchObject([{ roleName: "Script conversion" }]);
    expect(at(`${slot}:fr`)?.title).toBe("[fr] Dosing red light");

    translateCalls.length = 0;
    const before = h.listCityRecords(DeckArticles.type);
    await h.deliver(h.coordinator, Marks.type, `${h.cityDid}~second`, { to: "open" });
    await settle();
    expect(translateCalls).toEqual([]);
    expect(h.listCityRecords(DeckArticles.type)).toEqual(before);
  });

  test("reads the language of an original that names none, and puts it back where a translation into that language covered it", async () => {
    const translateCalls: string[] = [];
    const h = await setupHarness({ translateCalls });
    const publish = async (
      work: string,
      key: string,
      lang: string,
      title: string,
      agent: readonly { name: string; roleName: string }[] = [],
    ) => {
      const paragraphs = [{ t: 0, text: `${title}. The nervous system decides how the body holds tension.` }];
      const bytes = utf8(JSON.stringify({ lang, title, lead: title, sections: [{ slide: 1, t: 0, title, paragraphs }] }));
      const blob = h.makeBlob(bytes);
      const stat = await h.root.cities.put(DeckArticles.type, key, {
        kind: "recap",
        work,
        title,
        lang,
        file: blob.cid.toString(),
        size: bytes.byteLength,
        blob: blob.ref,
        ...(agent.length > 0 ? { agent: agent.map((a) => ({ ...a, operator: { type: "Organization", did: h.cityDid } })) } : {}),
      });
      expect(stat).toBe("ok");
      return blob;
    };
    const settle = async () => {
      await h.engine.settled();
      await h.root.cities.settled();
      await h.engine.settled();
    };
    const at = (key: string) => h.listCityRecords(DeckArticles.type).find((r) => r.key === key)?.body;
    const slotOf = (work: string) => sha256Hex(`work:${work}`).slice(0, 32);
    const covered = slotOf("covered");
    const [coveredOriginal, oldTranslation, freshOriginal] = [
      await publish("covered", "covered-orig", "", "Pain, Posture & the Nervous System"),
      await publish("covered", `${covered}:en`, "en", "Pain, Posture, and the Nervous System", [
        { name: "Archive", roleName: "Translation" },
      ]),
      await publish("fresh", "fresh-orig", "", "The Heart of Aging"),
    ];
    await oldTranslation.upload();
    await coveredOriginal.upload();
    await freshOriginal.upload();
    await settle();

    expect(translateCalls).toContain("fr");
    expect(translateCalls).not.toContain("en");
    expect(at(`${slotOf("fresh")}:en`)).toBeUndefined();
    expect(at(`${covered}:en`)).toEqual(at("covered-orig"));
    expect(at(`${covered}:fr`)?.title).toBe("[fr] Pain, Posture & the Nervous System");

    translateCalls.length = 0;
    const before = h.listCityRecords(DeckArticles.type);
    await h.deliver(h.coordinator, Marks.type, `${h.cityDid}~again`, { to: "open" });
    await settle();
    expect(translateCalls).toEqual([]);
    expect(h.listCityRecords(DeckArticles.type)).toEqual(before);
  });

  test("converts scripts first, then repairs wrong-language editions, then fills missing ones", async () => {
    let waiting = true;
    const calls: { readonly lang: string; readonly text: string }[] = [];
    let convertedAtFirstCall: string | undefined;
    const h = await setupHarness({
      translateCalls: [],
      strayLang: () => (waiting ? "de" : undefined),
      onTranslate: (segs, lang) => {
        const text = segs[0]?.text ?? "";
        if (waiting) {
          if (text === "Older article") throw new Error("model down");
          return;
        }
        if (calls.length === 0) convertedAtFirstCall = titleOf("script", "zh-Hans");
        calls.push({ lang, text });
      },
    });
    const titleOf = (work: string, lang: string) => {
      const found = h.listCityRecords(DeckArticles.type).find((r) => r.body.work === work && r.body.lang === lang);
      return found ? String(found.body.title) : undefined;
    };
    const settle = async () => {
      await h.engine.settled();
      await h.root.cities.settled();
      await h.engine.settled();
    };
    const publish = async (work: string, lang: string, title: string) => {
      const bytes = utf8(
        JSON.stringify({ lang, title, lead: title, sections: [{ slide: 1, t: 0, title, paragraphs: [{ t: 0, text: title }] }] }),
      );
      const blob = h.makeBlob(bytes);
      const body = { kind: "recap", work, title, lang, file: blob.cid.toString(), size: bytes.byteLength, blob: blob.ref };
      await h.deliver(h.coordinator, DeckArticles.type, `${work}:${lang}`, body);
      await blob.upload();
      return body;
    };
    await publish("older", "en", "Older article");
    await publish("newer", "en", "Newer article");
    await publish("script", "zh-Hant", "講座的劑量說明");
    const revised = await publish("draft", "zh-Hant", "講座的組織深度說明");
    await settle();
    expect(titleOf("older", "de")).toBeUndefined();
    expect(titleOf("newer", "de")).toBe("模型把原文照抄了回来");
    expect(titleOf("script", "zh-Hans")).toBe("讲座的剂量说明");

    waiting = false;
    await h.deliver(h.coordinator, DeckArticles.type, "script:zh-Hant", { ...revised, work: "script" });
    await settle();
    expect(convertedAtFirstCall).toBe("讲座的组织深度说明");
    const firstFill = calls.findIndex((call) => call.lang !== "de");
    expect(calls.slice(0, firstFill).map((call) => call.text)).toContain("Newer article");
    expect(calls.slice(firstFill).map((call) => call.text)).toContain("Older article");
    expect(calls.findIndex((call) => call.text === "Older article")).toBeGreaterThanOrEqual(firstFill);
    expect(titleOf("newer", "de")).toBe("[de] Newer article");
    expect(titleOf("older", "de")).toBe("[de] Older article");
  });

  test("translates a single line again when it came back in the wrong language, once until the next start", async () => {
    const asked: string[] = [];
    const times = (text: string) => asked.filter((t) => t === text).length;
    const h = await setupHarness({
      translateCalls: [],
      strayText: (text, lang) => lang === "de" && (text === "Bad title" || (text === "Good title" && times(text) === 1)),
      onTranslate: (segs, lang) => {
        if (lang === "de") asked.push(...segs.map((seg) => seg.text));
      },
    });
    const settle = async () => {
      await h.engine.settled();
      await h.root.cities.settled();
      await h.engine.settled();
    };
    const titleOf = (work: string) =>
      h.listCityRecords(DeckArticles.type).find((r) => r.body.work === work && r.body.lang === "de")?.body.title;
    for (const [work, title] of [
      ["good", "Good title"],
      ["bad", "Bad title"],
    ] as const) {
      const paragraphs = ["one", "two", "three"].map((n, t) => ({ t, text: `${work} paragraph ${n}` }));
      const bytes = utf8(
        JSON.stringify({ lang: "en", title, lead: `${work} lead`, sections: [{ slide: 1, t: 0, title: `${work} section`, paragraphs }] }),
      );
      const blob = h.makeBlob(bytes);
      await h.deliver(h.coordinator, DeckArticles.type, `${work}:en`, {
        kind: "recap",
        work,
        title,
        lang: "en",
        file: blob.cid.toString(),
        size: bytes.byteLength,
        blob: blob.ref,
      });
      await blob.upload();
    }
    for (const key of ["first", "second", "third"]) {
      await h.deliver(h.coordinator, Marks.type, `${h.cityDid}~${key}`, { to: "open" });
      await settle();
    }
    expect(titleOf("good")).toBe("[de] Good title");
    expect(titleOf("bad")).toBe("模型把原文照抄了回来");
    expect(times("Good title")).toBe(2);
    expect(times("Bad title")).toBe(2);
    expect(times("good paragraph one")).toBe(1);
  });

  test("translates waiting articles before waiting captions in the same pass", async () => {
    let modelDown = true;
    const texts: string[] = [];
    const h = await setupHarness({
      translateCalls: [],
      onTranslate: (segs) => {
        if (modelDown) throw new Error("model down");
        texts.push(...segs.map((seg) => seg.text));
      },
    });
    const settle = async () => {
      await h.engine.settled();
      await h.root.cities.settled();
      await h.engine.settled();
    };
    const captions = transcriptBytes({ segs: [{ t: 0, d: 4_000, sp: "1", text: "A spoken caption." }] });
    const captionBlob = h.makeBlob(captions);
    const audio = h.makeBlob(new Uint8Array([1, 2, 3]), "audio/ogg");
    await h.deliver(h.speaker, Takes.type, "tk-queue", {
      event: `${h.coordinator.did}~ev-1`,
      title: "Recording",
      start: 1_000_000,
      end: 1_005_000,
      mime: "audio/ogg",
      parts: [{ n: 0, file: audio.cid.toString(), size: 3, t0: 0, dur: 5_000, mime: "audio/ogg", lv: "456", blob: audio.ref }],
      text: { file: captionBlob.cid.toString(), size: captions.byteLength, blob: captionBlob.ref },
    });
    await captionBlob.upload();
    await audio.upload();

    const title = "A written article";
    const article = utf8(
      JSON.stringify({ lang: "en", title, lead: title, sections: [{ slide: 1, t: 0, title, paragraphs: [{ t: 0, text: title }] }] }),
    );
    const articleBlob = h.makeBlob(article);
    const original = {
      kind: "recap",
      work: "queue",
      title,
      lang: "en",
      file: articleBlob.cid.toString(),
      size: article.byteLength,
      blob: articleBlob.ref,
    };
    await h.deliver(h.coordinator, DeckArticles.type, "queue:en", original);
    await articleBlob.upload();
    await settle();
    expect(h.listCityRecords(DeckArticles.type)).toEqual([]);
    expect(h.listCityRecords(ArchiveTranslations.type)).toEqual([]);

    modelDown = false;
    await h.deliver(h.coordinator, DeckArticles.type, "queue:en", { ...original, about: "Same text" });
    await settle();
    expect(texts).toContain("A spoken caption.");
    expect(texts.lastIndexOf(title)).toBeGreaterThanOrEqual(0);
    expect(texts.lastIndexOf(title)).toBeLessThan(texts.indexOf("A spoken caption."));
  });

  test("auto-attaches a single landscape Slides deck while ignoring portrait A4 summary PDFs, and records a conflict when >= 2 Slides decks coexist", async () => {
    const translateCalls: string[] = [];
    const h = await setupHarness({ translateCalls });

    const trBytes = transcriptBytes({ segs: [{ t: 1_000, d: 3_000, sp: "1", text: "Slide one introduction." }] });
    const trBlob = h.makeBlob(trBytes);
    const pdfBytes = utf8("%PDF-1.7\n1 0 obj << /Type /Pages /Count 3 >> endobj\n");
    const pdfBlob = h.makeBlob(pdfBytes, "application/pdf");
    const coverBlob = h.makeBlob(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), "image/jpeg");

    const evSingle = `${h.coordinator.did}~ev-single-slide`;
    await h.deliver(h.speaker, Takes.type, "tk-single", {
      event: evSingle,
      title: "Recording · Longevity Session",
      start: 2_000_000,
      end: 2_120_000,
      text: { file: trBlob.cid.toString(), size: trBytes.byteLength, blob: trBlob.ref },
    });
    await trBlob.upload();

    await h.deliver(h.speaker, FileMaterials.type, "portrait-handout", {
      kind: "file",
      title: "9-Page Portrait Notes",
      event: evSingle,
      pages: 9,
      file: {
        cid: pdfBlob.cid.toString(),
        type: "application/pdf",
        size: pdfBytes.byteLength,
        name: "notes-9p.pdf",
        blob: pdfBlob.ref,
      },
      cover: {
        cid: coverBlob.cid.toString(),
        type: "image/jpeg",
        size: 4,
        w: 595,
        h: 842,
        blob: coverBlob.ref,
      },
    });
    await pdfBlob.upload();
    await coverBlob.upload();
    await h.engine.settled();
    await h.root.cities.settled();
    expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(0);

    await h.deliver(h.speaker, FileMaterials.type, "landscape-slides", {
      kind: "file",
      title: "41-Page Talk Slides",
      event: evSingle,
      pages: 41,
      file: {
        cid: pdfBlob.cid.toString(),
        type: "application/pdf",
        size: pdfBytes.byteLength,
        name: "talk-41p.pdf",
        blob: pdfBlob.ref,
      },
      cover: {
        cid: coverBlob.cid.toString(),
        type: "image/jpeg",
        size: 4,
        w: 1920,
        h: 1080,
        blob: coverBlob.ref,
      },
    });
    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    const decks = h.listCityRecords(DeckMaterials.type);
    expect(decks).toHaveLength(1);
    expect(decks[0]?.body).toMatchObject({
      title: "Longevity Session",
      pages: 41,
      take: `${h.speaker.did}~tk-single`,
      event: evSingle,
    });
    const flips = h.listCityRecords(DeckFlips.type);
    expect(flips).toHaveLength(1);
    expect(h.engine.store.getSlideConflict(evSingle)).toBeUndefined();

    const evConflict = `${h.coordinator.did}~ev-multi-slides`;
    await h.deliver(h.speaker, Takes.type, "tk-conflict", {
      event: evConflict,
      title: "Panel Session",
      start: 3_000_000,
      end: 3_120_000,
      text: { file: trBlob.cid.toString(), size: trBytes.byteLength, blob: trBlob.ref },
    });
    for (const key of ["deck-a", "deck-b"]) {
      await h.deliver(h.speaker, FileMaterials.type, key, {
        kind: "file",
        title: `Panel Slides ${key}`,
        event: evConflict,
        pages: 20,
        file: {
          cid: pdfBlob.cid.toString(),
          type: "application/pdf",
          size: pdfBytes.byteLength,
          name: `${key}.pdf`,
          blob: { $type: "blob", ref: pdfBlob.cid, mime: "application/pdf", size: pdfBytes.byteLength },
        },
        cover: {
          cid: coverBlob.cid.toString(),
          type: "image/jpeg",
          size: 4,
          w: 1920,
          h: 1080,
          blob: { $type: "blob", ref: coverBlob.cid, mime: "image/jpeg", size: 4 },
        },
      });
    }
    await h.engine.settled();

    expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(1);
    const conflict = h.engine.store.getSlideConflict(evConflict);
    expect(conflict?.takeRef).toBe(`${h.speaker.did}~tk-conflict`);
    expect(conflict?.slideRefs).toEqual([`${h.speaker.did}~deck-a`, `${h.speaker.did}~deck-b`]);
  });
});

describe("city workflow replay handoff", () => {
  test("shows one read-only editorial update per finished public event, with only a visible replay link", async () => {
    const { h, board, m, data, ref } = await boardFixture();
    const end = Number(data.event.end);
    const read = () => board.editorial?.(end - 1);
    await h.deliver(h.coordinator, Events.type, "future", { ...data.event, end: Date.now() + 3_600_000 });
    await h.deliver(h.coordinator, Events.type, "live", { ...data.event, state: "live" });
    await h.deliver(h.coordinator, Events.type, "declined", data.event);
    await h.deliver(h.coordinator, "ev/review", `${h.coordinator.did}~declined`, { ok: false });
    const expected = [{ event: ref, title: data.event.title, replay: "ready", href: m.href, updatedAt: expect.any(Number) }];
    expect(read()).toEqual(expected);
    expect(board.editorial?.(end)).toEqual([]);
    const open = vi.spyOn(h.root.records, "openBlob");
    expect(read()).toEqual(expected);
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
    expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(0);
    await h.deliver(h.speaker, Takes.type, "second", { ...data.take, title: "Second recording" });
    expect(read()).toHaveLength(1);
    await h.deliver(h.speaker, Marks.type, `${h.speaker.did}~tape-second`, { to: "mine" });
    expect(read()).toEqual(expected);
    await h.deliver(h.speaker, Marks.type, `${h.speaker.did}~tape-recording`, { to: "mine" });
    expect(read()).toEqual([{ event: ref, title: data.event.title, replay: "waiting", href: "", updatedAt: end }]);
    await h.deliver(h.coordinator, Edits.type, ref, { ...data.event, scope: "polis" });
    expect(read()).toEqual([]);
  });

  test("keeps legacy pairing off, verifies public evidence and hands off one canonical replay", async () => {
    const { h, board, m } = await boardFixture();
    expect(JSON.parse(m.evidence)).toMatchObject({
      transcript: [{ t: 0 }, { t: 10000 }],
      candidates: [{ pages: [{ page: 1 }, { page: 2, text: "The blue curve shows a 23 percent change." }] }],
    });
    await expect(board.attach(m.id, m.version, () => false)).rejects.toThrow();
    expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(0);
    const first = await board.attach(m.id, m.version, () => true);
    expect(first.href).toMatch(/^\/archive\/b\/river-readings-/);
    expect(first.evidence).toContain("River readings slides");
    expect(first.evidence).toContain("Page 1 at 0:00");
    expect(first.evidence).toContain("Page 2 at 0:10");
    expect(first.evidence).toContain("The river sensors record hourly readings.");
    expect(first.evidence).not.toContain("did:zu:");
    expect(first.evidence.length).toBeLessThan(450);
    const [published] = await board.scan(0);
    expect(published).toMatchObject({ state: "attached", version: m.version, href: first.href });
    expect(board.editorial?.(0)).toMatchObject([{ replay: "ready", href: first.href }]);
    expect(await board.attach(m.id, m.version, () => true)).toEqual(first);
    expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(1);
    expect(h.listCityRecords(DeckMaterials.type)[0]?.body).toMatchObject({ take: m.id, pages: 2 });
    expect(h.listCityRecords(DeckFlips.type)[0]?.body).toMatchObject({
      src: "auto",
      flips: [
        { page: 1, t: 0 },
        { page: 2, t: 10000 },
      ],
    });
    const key = h.listCityRecords(DeckMaterials.type)[0]?.key;
    await h.deliver(h.coordinator, DeckFlips.type, `${h.cityDid}~${key}`, { src: "hand", flips: [{ page: 2, t: 0 }], end: 20000 });
    expect((await board.scan(0))[0]?.state).toBe("locked");
    await expect(board.attach(m.id, m.version, () => true)).rejects.toThrow();
  });

  test("fails closed when a second slide deck arrives, a source is hidden or an event changes visibility", async () => {
    const { h, board, m, data, ref } = await boardFixture();
    await h.deliver(h.speaker, FileMaterials.type, "private", { ...data.slide, title: "Private draft", private: true });
    expect((await board.scan(0))[0]?.evidence).not.toContain("Private draft");
    await h.deliver(h.speaker, FileMaterials.type, "second", { ...data.slide, title: "A different version" });
    const [conflict] = await board.scan(0);
    expect(conflict?.state).toBe("conflict");
    expect(conflict?.version).not.toBe(m.version);
    await expect(board.attach(m.id, m.version, () => true)).rejects.toThrow();
    await h.deliver(h.coordinator, Edits.type, ref, { ...data.event, scope: "polis" });
    expect(await board.scan(0)).toEqual([]);
    await h.deliver(h.coordinator, Edits.type, ref, { ...data.event, scope: "public" });
    await h.deliver(h.speaker, Marks.type, `${h.speaker.did}~tape-recording`, { to: "mine" });
    expect(await board.scan(0)).toMatchObject([{ id: ref, state: "missing" }]);
    expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(0);
  });

  test("opens the original and delivered routes as one public Archive replay with timed slides and transcript", async () => {
    const { h, board, m } = await boardFixture();
    const output = await board.attach(m.id, m.version, () => true);
    const { cityDid: did } = h,
      storage = h.root.records.storage;
    const takes = selectRecords(storage, did, Takes.type, Takes.fits);
    const text = takes[0]?.body.text;
    const bytes = text && (await h.readBlob(text.file));
    const transcript = bytes && readTranscript(bytes);
    if (!transcript || !text) throw new Error("Expected a transcript.");
    const world = fold(
      { did, label: "Test", residents: [h.speaker.did, h.coordinator.did], coordinators: [h.coordinator.did] },
      {
        decks: selectRecords(storage, did, DeckMaterials.type, DeckMaterials.fits),
        flips: selectRecords(storage, did, DeckFlips.type, DeckFlips.fits),
        files: selectRecords(storage, did, FileMaterials.type, FileMaterials.fits),
        channels: [],
        items: [],
        connects: [],
        edits: [],
        sharers: [],
        marks: [],
        hides: [],
        comments: [],
        calendar: [],
        tapes: { takes, transcripts: new Map([[text.file, transcript]]), translations: new Map() },
      },
      { tz: "UTC", waiting: () => false },
    );
    const blocks = new Map(
      [...world.blocks].map(([id, b]) => [
        id,
        {
          ...b,
          inCity: true,
          may: { see: visible(world, b, ""), talk: false, share: false, open: false, hide: false, drop: false, mine: false },
        },
      ]),
    );
    const key = (href: string) => resolveBlockId({ blocks }, href.split("/").at(-1) ?? "");
    const replay = blocks.get(key(output.href));
    expect(replay).toMatchObject({
      kind: "deck",
      take: m.id,
      pages: 2,
      may: { see: true },
      creator: [{ name: "Presenter" }],
      flip: {
        src: "auto",
        flips: [
          { t: 0, page: 1 },
          { t: 10000, page: 2 },
        ],
      },
    });
    expect(key(m.href)).toEqual(replay?.id);
    const tape = world.tapes.get(m.id);
    expect(tape?.names.get("1")).toBe("Presenter");
    expect(tape?.dur).toBe(20000);
    expect(tape?.segs.map((s) => s.t)).toEqual([0, 10000]);
    expect(tape?.parts[0]?.mime).toBe("audio/wav");
    expect([...blocks.values()].filter((b) => b.take === m.id && !b.supersededBy && b.may.see)).toHaveLength(1);
  });

  test("lists ended public events with no public recording, without exposing a withdrawn take", async () => {
    const { h, board, m, data, ref } = await boardFixture();
    await h.deliver(h.speaker, Marks.type, m.id, { to: "mine" });
    await h.deliver(h.coordinator, Events.type, "future", { ...data.event, start: Date.now() + 100000, end: Date.now() + 200000 });
    const list = await board.scan(0);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ state: "missing", id: ref, title: data.event.title, href: expect.stringMatching(/^\/events\//) });
    expect(list[0]?.evidence).not.toContain(m.id);
  });

  test("resumes a partial deck write after permission returns, without redelivering it", async () => {
    const { h, board, m, stop } = await boardFixture();
    await expect(board.attach(m.id, m.version, () => h.listCityRecords(DeckMaterials.type).length === 0)).rejects.toThrow();
    const before = h.listCityRecords(DeckMaterials.type);
    expect(before).toHaveLength(1);
    expect(h.listCityRecords(DeckFlips.type)).toHaveLength(0);
    stop();
    const resumed = board.manage(() => true);
    stop();
    await board.attach(m.id, m.version, () => true);
    expect(h.root.records.storage.existing(h.cityDid)?.atPath(DeckMaterials.type, before[0]?.key ?? "")).toHaveLength(1);
    expect(h.listCityRecords(DeckFlips.type)).toHaveLength(1);
    resumed();
  });

  test("does not disclose or act on clock-deferred changes to public material", async () => {
    const { h, board, m, data } = await boardFixture();
    await h.deliver(h.speaker, FileMaterials.type, "slides", { ...data.slide, title: "Scheduled version" }, Date.now() + 900000);
    const rows = await board.scan(0);
    expect(rows).toEqual([m]);
  });

  test("refuses withdrawn authority and a changed source, even while work is queued", async () => {
    const { h, board, m, data, stop } = await boardFixture();
    await h.deliver(h.speaker, FileMaterials.type, "slides", { ...data.slide, title: "Updated deck" });
    const [changed] = await board.scan(0);
    if (!changed) throw new Error("Missing replay");
    expect(changed.version).not.toBe(m.version);
    await expect(board.attach(m.id, m.version, () => true)).rejects.toThrow();
    stop();
    await expect(board.attach(m.id, changed.version, () => true)).rejects.toThrow();
    await h.engine.settled();
    expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(0);
  });

  test("0212: publicSlides falls back to PDF MediaBox/CropBox aspect ratio when w/h and cover are absent", async () => {
    const translateCalls: string[] = [];
    const h = await setupHarness({ translateCalls });

    const trBytes = transcriptBytes({ segs: [{ t: 1_000, d: 3_000, sp: "1", text: "Comparing portrait and landscape PDFs." }] });
    const trBlob = h.makeBlob(trBytes);
    const portraitPdf = utf8(
      "%PDF-1.7\n1 0 obj << /Type /Pages /Count 9 >> endobj\n2 0 obj << /Type /Page /MediaBox [0 0 595 842] >> endobj\n%%EOF\n",
    );
    const portraitBlob = h.makeBlob(portraitPdf, "application/pdf");
    const landscapePdf = utf8(
      "%PDF-1.7\n1 0 obj << /Type /Pages /Count 24 >> endobj\n2 0 obj << /Type /Page /MediaBox [0 0 960 540] >> endobj\n%%EOF\n",
    );
    const landscapeBlob = h.makeBlob(landscapePdf, "application/pdf");

    const evRef = `${h.coordinator.did}~ev-pdf-box-fallback`;
    await h.deliver(h.speaker, Takes.type, "tk-pdf-box", {
      event: evRef,
      title: "Recording · PDF Box Fallback",
      start: 4_000_000,
      end: 4_120_000,
      text: { file: trBlob.cid.toString(), size: trBytes.byteLength, blob: trBlob.ref },
    });
    await trBlob.upload();

    await h.deliver(h.speaker, FileMaterials.type, "portrait-no-dims", {
      kind: "file",
      title: "Event Booklet",
      event: evRef,
      pages: 9,
      file: {
        cid: portraitBlob.cid.toString(),
        type: "application/pdf",
        size: portraitPdf.byteLength,
        name: "booklet.pdf",
        blob: portraitBlob.ref,
      },
    });
    await h.engine.settled();
    await portraitBlob.upload();
    await h.engine.settled();
    await h.root.cities.settled();
    expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(0);

    await h.deliver(h.speaker, FileMaterials.type, "landscape-no-dims", {
      kind: "file",
      title: "Session Visuals",
      event: evRef,
      pages: 24,
      file: {
        cid: landscapeBlob.cid.toString(),
        type: "application/pdf",
        size: landscapePdf.byteLength,
        name: "visuals.pdf",
        blob: landscapeBlob.ref,
      },
    });
    await landscapeBlob.upload();
    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    const decks = h.listCityRecords(DeckMaterials.type);
    expect(decks).toHaveLength(1);
    expect(decks[0]?.body).toMatchObject({
      title: "PDF Box Fallback",
      pages: 24,
      take: `${h.speaker.did}~tk-pdf-box`,
      event: evRef,
    });
  });

  test("0218: defers auto-attach and board readiness while a dims-less landscape PDF blob is pending, then records conflict on arrival", async () => {
    const translateCalls: string[] = [];
    const h = await setupHarness({ translateCalls });
    const evRef = `${h.coordinator.did}~ev-pending-landscape`;
    const data = publicReplayFixture(evRef);
    const [tr, deckAFile, audio] = data.blobs;
    if (!tr || !deckAFile || !audio) throw new Error("Missing replay blobs");

    const deckBPdf = utf8(
      [
        "%PDF-1.7",
        "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
        "2 0 obj << /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >> endobj",
        "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 720 405] /Contents 5 0 R >> endobj",
        "4 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 720 405] /Contents 6 0 R >> endobj",
        "5 0 obj << /Length 44 >> stream",
        "BT /F1 18 Tf 48 185 Td (Second deck opening slide) Tj ET",
        "endstream endobj",
        "6 0 obj << /Length 44 >> stream",
        "BT /F1 18 Tf 48 185 Td (Second deck closing slide) Tj ET",
        "endstream endobj",
        "%%EOF",
      ].join("\n"),
    );
    const deckBBlob = h.makeBlob(deckBPdf, "application/pdf");

    await h.deliver(h.coordinator, Events.type, "ev-pending-landscape", data.event);
    await h.deliver(h.speaker, Takes.type, "tk-pending-landscape", data.take);
    await h.deliver(h.speaker, FileMaterials.type, "deck-a", data.slide);
    await h.deliver(h.speaker, FileMaterials.type, "deck-b", {
      kind: "file",
      title: "Alternate Talk Deck",
      event: evRef,
      pages: 2,
      file: {
        cid: deckBBlob.cid.toString(),
        type: "application/pdf",
        size: deckBPdf.byteLength,
        name: "deck-b.pdf",
        blob: deckBBlob.ref,
      },
    });
    expect(await h.root.records.putBlob(deckAFile.cid, new Blob([deckAFile.bytes.slice()]).stream(), deckAFile.bytes.length)).toBe(
      "stored",
    );
    expect(await h.root.records.putBlob(audio.cid, new Blob([audio.bytes.slice()]).stream(), audio.bytes.length)).toBe("stored");
    expect(await h.root.records.putBlob(tr.cid, new Blob([tr.bytes.slice()]).stream(), tr.bytes.length)).toBe("stored");
    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(0);
    expect(h.engine.store.getSlideConflict(evRef)).toBeUndefined();
    const [pendingRow] = await h.root.venueBoard.scan(0);
    expect(pendingRow?.state).toBe("missing");

    await deckBBlob.upload();
    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(0);
    const conflict = h.engine.store.getSlideConflict(evRef);
    expect(conflict?.takeRef).toBe(`${h.speaker.did}~tk-pending-landscape`);
    expect(conflict?.slideRefs).toEqual([`${h.speaker.did}~deck-a`, `${h.speaker.did}~deck-b`]);
    const [conflictRow] = await h.root.venueBoard.scan(0);
    expect(conflictRow?.state).toBe("conflict");
  });

  test("0218: defers auto-attach while a dims-less portrait A4 PDF blob is pending, then attaches sole deck once portrait bytes arrive", async () => {
    const translateCalls: string[] = [];
    const h = await setupHarness({ translateCalls });
    const evRef = `${h.coordinator.did}~ev-pending-portrait`;
    const data = publicReplayFixture(evRef);
    const [tr, deckAFile, audio] = data.blobs;
    if (!tr || !deckAFile || !audio) throw new Error("Missing replay blobs");

    const portraitPdf = utf8(
      "%PDF-1.7\n1 0 obj << /Type /Pages /Count 9 >> endobj\n2 0 obj << /Type /Page /MediaBox [0 0 595 842] >> endobj\n%%EOF\n",
    );
    const portraitBlob = h.makeBlob(portraitPdf, "application/pdf");

    await h.deliver(h.coordinator, Events.type, "ev-pending-portrait", data.event);
    await h.deliver(h.speaker, Takes.type, "tk-pending-portrait", data.take);
    await h.deliver(h.speaker, FileMaterials.type, "deck-a", data.slide);
    await h.deliver(h.speaker, FileMaterials.type, "portrait-booklet", {
      kind: "file",
      title: "Event Booklet",
      event: evRef,
      pages: 9,
      file: {
        cid: portraitBlob.cid.toString(),
        type: "application/pdf",
        size: portraitPdf.byteLength,
        name: "booklet.pdf",
        blob: portraitBlob.ref,
      },
    });
    expect(await h.root.records.putBlob(deckAFile.cid, new Blob([deckAFile.bytes.slice()]).stream(), deckAFile.bytes.length)).toBe(
      "stored",
    );
    expect(await h.root.records.putBlob(audio.cid, new Blob([audio.bytes.slice()]).stream(), audio.bytes.length)).toBe("stored");
    expect(await h.root.records.putBlob(tr.cid, new Blob([tr.bytes.slice()]).stream(), tr.bytes.length)).toBe("stored");
    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(0);
    const [pendingRow] = await h.root.venueBoard.scan(0);
    expect(pendingRow?.state).toBe("missing");

    await portraitBlob.upload();
    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    const decks = h.listCityRecords(DeckMaterials.type);
    expect(decks).toHaveLength(1);
    expect(decks[0]?.body).toMatchObject({
      take: `${h.speaker.did}~tk-pending-portrait`,
      event: evRef,
      pages: 2,
    });
    expect(h.engine.store.getSlideConflict(evRef)).toBeUndefined();
  });

  test("0218: VenueBoard blocks attach while an ambiguous PDF blob is pending and ignores deterministic summary.pdf without waiting on bytes", async () => {
    const { h, board, m, ref } = await boardFixture();
    const portraitPdf = utf8(
      "%PDF-1.7\n1 0 obj << /Type /Pages /Count 9 >> endobj\n2 0 obj << /Type /Page /MediaBox [0 0 595 842] >> endobj\n%%EOF\n",
    );
    const portraitBlob = h.makeBlob(portraitPdf, "application/pdf");
    const summaryPdf = utf8("%PDF-1.7\n1 0 obj << /Type /Page /MediaBox [0 0 960 540] >> endobj\n%%EOF\n");
    const summaryBlob = h.makeBlob(summaryPdf, "application/pdf");

    await h.deliver(h.speaker, FileMaterials.type, "summary-file", {
      kind: "file",
      title: "Session Summary",
      event: ref,
      pages: 9,
      file: {
        cid: summaryBlob.cid.toString(),
        type: "application/pdf",
        size: summaryPdf.byteLength,
        name: "summary.pdf",
        blob: summaryBlob.ref,
      },
    });
    const [stillReady] = await board.scan(0);
    expect(stillReady?.state).toBe("ready");

    await h.deliver(h.speaker, FileMaterials.type, "pending-booklet", {
      kind: "file",
      title: "Event Booklet",
      event: ref,
      pages: 9,
      file: {
        cid: portraitBlob.cid.toString(),
        type: "application/pdf",
        size: portraitPdf.byteLength,
        name: "booklet.pdf",
        blob: portraitBlob.ref,
      },
    });
    const [deferred] = await board.scan(0);
    expect(deferred?.state).toBe("missing");
    expect(deferred?.version).not.toBe(m.version);
    await expect(board.attach(m.id, m.version, () => true)).rejects.toThrow();
    await expect(board.attach(m.id, deferred?.version ?? "", () => true)).rejects.toThrow();

    await portraitBlob.upload();
    await h.engine.settled();
    const [resolved] = await board.scan(0);
    expect(resolved?.state).toBe("ready");
    await board.attach(m.id, resolved?.version ?? "", () => true);
    expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(1);
  });

  test("0218: classifies exported.pptx.pdf immediately as slides without waiting on PDF bytes and detects conflict with deck-a", async () => {
    const translateCalls: string[] = [];
    const h = await setupHarness({ translateCalls });
    const evRef = `${h.coordinator.did}~ev-pptx-pdf`;
    const data = publicReplayFixture(evRef);
    const [tr, deckAFile, audio] = data.blobs;
    if (!tr || !deckAFile || !audio) throw new Error("Missing replay blobs");

    const pptxPdfBytes = utf8("%PDF-1.7\n1 0 obj << /Type /Pages /Count 12 >> endobj\n%%EOF\n");
    const pptxPdfBlob = h.makeBlob(pptxPdfBytes, "application/pdf");

    await h.deliver(h.coordinator, Events.type, "ev-pptx-pdf", data.event);
    await h.deliver(h.speaker, Takes.type, "tk-pptx-pdf", data.take);
    await h.deliver(h.speaker, FileMaterials.type, "deck-a", data.slide);
    await h.deliver(h.speaker, FileMaterials.type, "exported-pptx-pdf", {
      kind: "file",
      title: "Exported Presentation",
      event: evRef,
      pages: 12,
      file: {
        cid: pptxPdfBlob.cid.toString(),
        type: "application/pdf",
        size: pptxPdfBytes.byteLength,
        name: "exported.pptx.pdf",
        blob: pptxPdfBlob.ref,
      },
    });

    const storage = h.root.records.storage;
    const officeDids = new Set<string>([h.cityDid, h.coordinator.did]);
    const hidden = collectHiddenKeys(storage, h.cityDid, officeDids);
    const marks = collectMarksByKey(storage, h.cityDid);
    const connected = collectEventConnections(storage, h.cityDid);
    const slideState = publicSlideState(storage, h.cityDid, officeDids, hidden, marks, connected);
    expect(slideState.pendingByEvent.get(evRef)).toBeUndefined();
    expect(slideState.slidesByEvent.get(evRef)?.map((s) => s.ref)).toEqual([
      `${h.speaker.did}~deck-a`,
      `${h.speaker.did}~exported-pptx-pdf`,
    ]);

    expect(await h.root.records.putBlob(deckAFile.cid, new Blob([deckAFile.bytes.slice()]).stream(), deckAFile.bytes.length)).toBe(
      "stored",
    );
    expect(await h.root.records.putBlob(audio.cid, new Blob([audio.bytes.slice()]).stream(), audio.bytes.length)).toBe("stored");
    expect(await h.root.records.putBlob(tr.cid, new Blob([tr.bytes.slice()]).stream(), tr.bytes.length)).toBe("stored");
    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(0);
    const conflict = h.engine.store.getSlideConflict(evRef);
    expect(conflict?.takeRef).toBe(`${h.speaker.did}~tk-pptx-pdf`);
    expect(conflict?.slideRefs).toEqual([`${h.speaker.did}~deck-a`, `${h.speaker.did}~exported-pptx-pdf`]);
    const [row] = await h.root.venueBoard.scan(0);
    expect(row?.state).toBe("missing");
  });
});
