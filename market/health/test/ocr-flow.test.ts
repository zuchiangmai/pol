import { describe, expect, it, vi } from "vitest";
import { AiError } from "../src/client/ai/ai-client.ts";
import type { ReadPage } from "../src/client/ai/ai-flow.ts";
import type { Extracted } from "../src/client/lib/ai/extract.ts";
import type { CheckAsk, MapAsk } from "../src/client/lib/ai/map.ts";
import type { OcrInput } from "../src/client/lib/health/db/ocr.ts";
import type { Img, OcrLine } from "../src/client/lib/health/ocr/types.ts";
import { pageText, readReport, saveReport } from "../src/client/ocr/ocr-flow.ts";

const line = (text: string, x: number, y: number): OcrLine => ({ text, box: { x, y, w: 90, h: 26 }, score: 1 });
const LINES: OcrLine[] = [
  line("项目", 40, 60),
  line("结果", 300, 60),
  line("葡萄糖", 40, 110),
  line("5.6", 300, 110),
  line("mmol/L", 480, 110),
  line("3.9-6.1", 640, 110),
];
const img: Img = { data: new Uint8ClampedArray(16), width: 2, height: 2 };
const pages = (list: ({ img: Img } | { lines: OcrLine[] })[]) => ({
  image: async () => img,
  pdf: async () => ({ pages: list, total: list.length }),
});
const file = (name = "a.png", type = "image/png") => new File([new Uint8Array([1, 2, 3])], name, { type });
const GOT: Extracted = {
  items: [{ name: "葡萄糖", v: 5.6, unit: "mmol/L", ref: "3.9-6.1", text: "葡萄糖 5.6 mmol/L 3.9-6.1", analyte: "Glucose" }],
  text: "全文",
  day: { y: 2021, m: 11, d: 7 },
  turns: [],
};

function rig(over: { seen?: boolean; got?: Extracted; read?: () => Promise<Extracted>; ingest?: () => unknown } = {}) {
  const ingestCalls: unknown[] = [];
  const asked: { pages: readonly ReadPage[] }[] = [];
  const read = vi.fn(async (p: readonly ReadPage[]) => {
    asked.push({ pages: p });
    return over.read ? over.read() : (over.got ?? GOT);
  });
  const db = {
    longOp: <T>(fn: () => Promise<T>) => fn(),
    rpc: {
      blobSeen: async () => over.seen ?? false,
      aliasCodes: async (a: { items: unknown[] }) => a.items.map(() => null),
      ingestOcr: async (a: unknown) => {
        ingestCalls.push(a);
        if (over.ingest) return over.ingest();
        return { importId: 7, matched: 0 };
      },
    },
  } as never;
  const d = { db, now: () => Date.UTC(2026, 0, 1), decoders: pages([{ img }]), ai: { read, map: async () => [], check: async () => [] } };
  return { d, read, asked, ingestCalls, run: (f = file()) => readAndSave(d, f) };
}

async function readAndSave(d: Parameters<typeof readReport>[0], f: File) {
  const r = await readReport(d, f);
  return r.ok ? saveReport(d, { sha: r.input.sha, scan: r.input.pages.some((p) => "img" in p) }, r.got) : r;
}

describe("reading a report with the verified AI only, then saving it", () => {
  it("sends the pages, and files the rows for review preselected by the LOINC lexicon", async () => {
    const r = rig();
    expect(await r.run()).toEqual({ ok: true, importId: 7, items: 1, matched: 0 });
    const a = r.ingestCalls[0] as {
      sha: string;
      source: string;
      items: Record<string, unknown>[];
      text: string;
      at: number;
      dated: boolean;
    };
    expect(a.sha).toMatch(/^[0-9a-f]{64}$/);
    expect(a.source).toBe("ai");
    expect(a.items).toEqual([
      { name: "葡萄糖", v: 5.6, unit: "mmol/L", ref: "3.9-6.1", text: "葡萄糖 5.6 mmol/L 3.9-6.1", pre: "loinc:2345-7" },
    ]);
    expect(a.text).toBe("全文");
    expect(new Date(a.at).getFullYear()).toBe(2021);
    expect(a.dated).toBe(true);
  });

  it("tells the review page whether the date was recognised", async () => {
    const r = rig({ got: { ...GOT, day: null } });
    await r.run();
    expect((r.ingestCalls[0] as { dated: boolean; at: number }).dated).toBe(false);
    expect((r.ingestCalls[0] as { at: number }).at).toBe(Date.UTC(2026, 0, 1));
  });

  it("a printed day after today is not taken as the date: the report waits for the person", async () => {
    const now = Date.UTC(2026, 0, 1);
    const r = rig({ got: { ...GOT, day: { y: 2027, m: 1, d: 5 } } });
    await r.run();
    expect(r.ingestCalls[0]).toMatchObject({ dated: false, at: now });
    const today = new Date(now);
    const same = rig({ got: { ...GOT, day: { y: today.getFullYear(), m: today.getMonth() + 1, d: today.getDate() } } });
    await same.run();
    expect(same.ingestCalls[0]).toMatchObject({ dated: true });
  });

  it("refuses to read anything without private AI turned on, and does not read the file", async () => {
    const r = rig();
    const image = vi.fn(async () => img);
    expect(await readReport({ ...r.d, ai: null, decoders: { image, pdf: async () => ({ pages: [], total: 0 }) } }, file())).toEqual({
      ok: false,
      code: "unconfigured",
    });
    expect(image).not.toHaveBeenCalled();
  });

  it("stops before sending when the same file was imported before", async () => {
    const r = rig({ seen: true });
    expect(await r.run()).toEqual({ ok: false, code: "dup" });
    expect(r.read).not.toHaveBeenCalled();
  });

  it("reads a file imported before again when asked to, and marks it seen", async () => {
    const r = rig({ seen: true });
    expect(await readReport(r.d, file(), { again: true })).toMatchObject({ ok: true, seen: true, got: GOT });
    expect(await readReport(rig().d, file(), { again: true })).not.toHaveProperty("seen");
    expect(r.ingestCalls).toEqual([]);
  });

  it("really stops when cancelled while the AI reads: nothing is saved", async () => {
    let cancelled = false;
    const r = rig({
      read: async () => {
        cancelled = true;
        throw new AiError("cancelled");
      },
    });
    expect(await readReport({ ...r.d, cancelled: () => cancelled }, file())).toEqual({ ok: false, code: "cancelled" });
    expect(r.ingestCalls).toEqual([]);
  });

  it("a failed or unverified answer saves nothing and says why", async () => {
    const r = rig({ read: async () => Promise.reject(new AiError("e2ee", "receipt")) });
    expect(await r.run()).toEqual({ ok: false, code: "ai_failed", detail: "e2ee: receipt", ai: "e2ee" });
    expect(r.ingestCalls).toEqual([]);
  });

  it("passes on why the key was refused, so the page can say it and point to settings", async () => {
    for (const code of ["auth", "quota", "rate"] as const) {
      const r = rig({ read: async () => Promise.reject(new AiError(code, "refused")) });
      expect(await r.run()).toMatchObject({ ok: false, code: "ai_failed", ai: code });
    }
  });

  it("says empty when no result row was found, and writes nothing", async () => {
    const r = rig({ got: { items: [], text: "", day: null, turns: [] } });
    expect(await r.run()).toEqual({ ok: false, code: "empty" });
    expect(r.ingestCalls).toEqual([]);
  });

  it('passes the reason along, so the page can show more than "save failed"', async () => {
    const r = rig({ ingest: () => Promise.reject(Object.assign(new Error("disk full"), { code: "internal" })) });
    expect(await r.run()).toEqual({ ok: false, code: "save", detail: "internal: disk full" });
  });

  it("refuses a file that is not an image or a PDF", async () => {
    expect(await rig().run(file("a.txt", "text/plain"))).toEqual({ ok: false, code: "unsupported" });
  });

  it("sends a PDF's text layer as text, and its scanned pages as images", async () => {
    const text = rig();
    await readAndSave({ ...text.d, decoders: pages([{ lines: LINES }]) }, file("a.pdf", "application/pdf"));
    expect(text.asked[0]?.pages).toEqual([{ text: pageText(LINES) }]);
    expect((text.ingestCalls[0] as { source: string }).source).toBe("ai-text");
    const mixed = rig();
    await readAndSave({ ...mixed.d, decoders: pages([{ lines: LINES }, { img }]) }, file("a.pdf", "application/pdf"));
    expect(mixed.asked[0]?.pages).toEqual([{ text: pageText(LINES) }, { img }]);
    expect((mixed.ingestCalls[0] as { source: string }).source).toBe("ai");
  });

  it("a second import of the same photo that slipped past the check still ends as dup", async () => {
    const r = rig({
      ingest: () => {
        throw Object.assign(new Error("blob_dup"), { code: "blob_dup" });
      },
    });
    expect(await r.run()).toEqual({ ok: false, code: "dup" });
  });
});

describe("pageText", () => {
  it("joins the cells of a row and puts rows on lines", () => {
    expect(pageText(LINES).split("\n").slice(-1)[0]).toBe("葡萄糖 5.6 mmol/L 3.9-6.1");
  });
});

describe("saveReport (the verified model names the rows no confirmed alias covers)", () => {
  const rows: Extracted = {
    items: [
      { name: "尿微量白蛋白", analyte: "Microalbumin", v: 10.45, unit: "mg/L", specimen: "urine", text: "尿微量白蛋白 10.45 mg/L" },
      { name: "肌酐(CREA.)", analyte: "Creatinine", v: 53.61, unit: "mg/dL", specimen: "urine", text: "肌酐(CREA.) 53.61 mg/dL" },
      { name: "ACR", analyte: "Albumin/Creatinine", v: 2.2, unit: "mg/mmol", specimen: "urine", text: "ACR 2.2 mg/mmol" },
      { name: "我的项目", v: 1, unit: "U/L", text: "我的项目 1 U/L" },
    ],
    text: "",
    day: { y: 2026, m: 3, d: 23 },
    turns: [],
  };
  const rig = (map: (asks: readonly MapAsk[]) => Promise<(string | null)[]>, same: (ask: CheckAsk) => boolean = () => false) => {
    const ingest: OcrInput[] = [];
    const asked: MapAsk[][] = [];
    const db = {
      longOp: <T>(fn: () => Promise<T>) => fn(),
      rpc: {
        blobSeen: async (a: { sha: string }) => a.sha === "b".repeat(64),
        aliasCodes: async (a: { items: { name: string }[] }) => a.items.map((x) => (x.name === "我的项目" ? "loinc:1742-6" : null)),
        ingestOcr: async (a: OcrInput) => (ingest.push(a), { importId: 1, matched: 1 }),
      },
    };
    const ai = {
      map: async (asks: readonly MapAsk[]) => (asked.push([...asks]), map(asks)),
      check: async (asks: readonly CheckAsk[]) => asks.map(same),
    };
    return {
      save: (sha = "a".repeat(64)) => saveReport({ db, now: () => 0, ai }, { sha, scan: true }, rows),
      ingest,
      asked,
      db,
      ai,
    };
  };

  it("asks only about rows no alias covers, and takes a pick only after it passes the checks", async () => {
    const t = rig(
      async () => ["loinc:14957-5", "loinc:2160-0", "loinc:14959-1"],
      (x) => x.term.code !== "loinc:2160-0",
    );
    expect(await t.save()).toMatchObject({ ok: true });
    expect(t.asked[0]?.map((a) => a.name)).toEqual(["尿微量白蛋白", "肌酐(CREA.)", "ACR"]);
    expect(t.asked[0]?.[1]?.choices.map((c) => c.code)).toContain("loinc:2161-8");
    expect(t.ingest[0]?.items.map((x) => x.named)).toEqual(["loinc:14957-5", undefined, "loinc:30000-4", undefined]);
  });

  it("still files the report for review when the model cannot name its rows, and says why", async () => {
    const t = rig(async () => Promise.reject(new AiError("rate", "Token rate limit exceeded")));
    expect(await t.save()).toEqual({ ok: true, importId: 1, items: 4, matched: 1, unnamed: "rate" });
    expect(t.ingest[0]?.items.map((x) => x.named)).toEqual([undefined, undefined, undefined, undefined]);
    const checked = rig(
      async () => ["loinc:14957-5", "loinc:2160-0", "loinc:14959-1"],
      () => {
        throw new AiError("quota", "API key quota exceeded");
      },
    );
    expect(await checked.save()).toMatchObject({ ok: true, unnamed: "quota" });
  });

  it("names only picks LOINC's own names for the row also point to; others only preselect the row", async () => {
    const t = rig(async () => ["loinc:2161-8", null, null]);
    await t.save();
    expect(t.ingest[0]?.items[0]).toMatchObject({ pre: "loinc:2161-8" });
    expect(t.ingest[0]?.items[0]?.named).toBeUndefined();
  });

  it("shows the model the right test though its unit needs converting, and the program keeps the pick", async () => {
    const ft3: Extracted = {
      items: [
        { name: "游离三碘甲状腺原氨酸(FT3)", analyte: "Triiodothyronine free (FT3)", v: 4.82, unit: "pmol/L", text: "FT3 4.82 pmol/L" },
      ],
      text: "",
      day: { y: 2026, m: 2, d: 10 },
      turns: [],
    };
    const asked: MapAsk[][] = [];
    const db = {
      longOp: <T>(fn: () => Promise<T>) => fn(),
      rpc: {
        blobSeen: async () => false,
        aliasCodes: async (a: { items: unknown[] }) => a.items.map(() => null),
        ingestOcr: async () => ({ importId: 1, matched: 1 }),
      },
    };
    const filed: OcrInput[] = [];
    const map = async (asks: readonly MapAsk[]) => (asked.push([...asks]), asks.map(() => "loinc:3051-0"));
    await saveReport(
      {
        db: { ...db, rpc: { ...db.rpc, ingestOcr: async (a: OcrInput) => (filed.push(a), { importId: 1, matched: 1 }) } },
        now: () => 0,
        ai: { map, check: async () => [] },
      },
      { sha: "f".repeat(64), scan: true },
      ft3,
    );
    expect(asked[0]?.[0]?.choices.map((c) => c.code)).toContain("loinc:3051-0");
    expect(filed[0]?.items[0]?.named).toBe("loinc:3051-0");
  });

  it("a pick the lexicon has no match for is taken only when the focused check confirms it, and preselects the row otherwise", async () => {
    const acr: Extracted = {
      items: [
        {
          name: "尿微量白蛋白/肌酐(ACR)",
          analyte: "Albumin/Creatinine ratio (ACR)",
          v: 19.49,
          unit: "mg/g",
          text: "ACR 19.49 mg/g",
          specimen: "urine",
        },
      ],
      text: "",
      day: { y: 2026, m: 3, d: 23 },
      turns: [],
    };
    const ingest: OcrInput[] = [];
    const db = {
      longOp: <T>(fn: () => Promise<T>) => fn(),
      rpc: {
        blobSeen: async () => false,
        aliasCodes: async (a: { items: unknown[] }) => a.items.map(() => null),
        ingestOcr: async (a: OcrInput) => (ingest.push(a), { importId: 1, matched: 1 }),
      },
    };
    const checked: CheckAsk[] = [];
    const map = async () => ["loinc:14959-1"];
    const no = async (asks: readonly CheckAsk[]) => (checked.push(...asks), asks.map(() => false));
    await saveReport({ db, now: () => 0, ai: { map, check: no } }, { sha: "e".repeat(64), scan: true }, acr);
    expect(ingest[0]?.items[0]?.named).toBeUndefined();
    expect(ingest[0]?.items[0]?.pre).toBe("loinc:14959-1");
    expect(checked[0]?.term).toMatchObject({ code: "loinc:14959-1", component: "Albumin/Creatinine", system: "Urine" });
    const yes = async (asks: readonly CheckAsk[]) => asks.map(() => true);
    await saveReport({ db, now: () => 0, ai: { map, check: yes } }, { sha: "e".repeat(64), scan: true }, acr);
    expect(ingest[1]?.items[0]?.named).toBe("loinc:14959-1");
  });

  it("a generated code, or a pick that folds into a listed one, still goes to the focused check", async () => {
    const dbil: Extracted = {
      items: [
        { name: "直接胆红素(DBIL)", analyte: "Bilirubin direct", v: 3.8, unit: "umol/L", text: "DBIL 3.8 umol/L" },
        { name: "超敏C反应蛋白(hs-CRP)", analyte: "hs-CRP", v: 0.8, unit: "mg/L", text: "hs-CRP 0.8 mg/L" },
      ],
      text: "",
      day: { y: 2026, m: 2, d: 10 },
      turns: [],
    };
    const filed: OcrInput[] = [];
    const checked: CheckAsk[] = [];
    const db = {
      longOp: <T>(fn: () => Promise<T>) => fn(),
      rpc: {
        blobSeen: async () => false,
        aliasCodes: async (a: { items: unknown[] }) => a.items.map(() => null),
        ingestOcr: async (a: OcrInput) => (filed.push(a), { importId: 1, matched: 1 }),
      },
    };
    const map = async () => ["loinc:14629-0", "loinc:30522-7"];
    const no = async (asks: readonly CheckAsk[]) => (checked.push(...asks), asks.map(() => false));
    await saveReport({ db, now: () => 0, ai: { map, check: no } }, { sha: "9".repeat(64), scan: true }, dbil);
    expect(checked.map((x) => x.term.code)).toEqual(["loinc:14629-0", "loinc:1988-5"]);
    expect(filed[0]?.items[0]).toMatchObject({ pre: "loinc:14629-0" });
    expect(filed[0]?.items.map((x) => x.named)).toEqual([undefined, undefined]);
  });

  it("a pick of a neighbouring test the lexicon does not agree with only preselects the row", async () => {
    const thyroid: Extracted = {
      items: [
        { name: "游离T3(FT3)", analyte: "Triiodothyronine free (FT3)", v: 4.8, unit: "pmol/L", text: "游离T3(FT3) 4.8 pmol/L" },
        { name: "血红蛋白(HGB)", analyte: "Hemoglobin (HGB)", v: 145, unit: "g/L", text: "血红蛋白(HGB) 145 g/L" },
      ],
      text: "",
      day: { y: 2026, m: 3, d: 23 },
      turns: [],
    };
    const ingest: OcrInput[] = [];
    const db = {
      longOp: <T>(fn: () => Promise<T>) => fn(),
      rpc: {
        blobSeen: async () => false,
        aliasCodes: async (a: { items: unknown[] }) => a.items.map(() => null),
        ingestOcr: async (a: OcrInput) => (ingest.push(a), { importId: 1, matched: 0 }),
      },
    };
    const ai = { map: async () => ["loinc:3053-6", "loinc:41995-2"], check: async (a: readonly CheckAsk[]) => a.map(() => false) };
    await saveReport({ db, now: () => 0, ai }, { sha: "c".repeat(64), scan: true }, thyroid);
    expect(ingest[0]?.items.map((x) => x.named)).toEqual([undefined, undefined]);
    expect(ingest[0]?.items.map((x) => x.pre)).toEqual(["loinc:3053-6", "loinc:41995-2"]);
  });

  it("a cancel while the model names the rows files nothing", async () => {
    const stop = new AbortController();
    const t = rig(async () => {
      stop.abort();
      return [];
    });
    const out = await saveReport({ db: t.db, now: () => 0, ai: t.ai, signal: stop.signal }, { sha: "d".repeat(64), scan: true }, rows);
    expect(out).toEqual({ ok: false, code: "cancelled" });
    expect(t.ingest).toEqual([]);
  });

  it("a file kept before is refused before anything is sent", async () => {
    const t = rig(async () => []);
    expect(await t.save("b".repeat(64))).toEqual({ ok: false, code: "dup" });
    expect(t.asked).toEqual([]);
  });

  it("offline, nothing is named and the rows wait for the person with the lexicon's guesses", async () => {
    const t = rig(() => Promise.reject(new TypeError("Failed to fetch")));
    expect(await t.save()).toMatchObject({ ok: true });
    expect(t.ingest[0]?.items.map((x) => x.named)).toEqual([undefined, undefined, undefined, undefined]);
    expect(t.ingest[0]?.items[0]?.pre).toBe("loinc:14957-5");
  });
});
