import { AiError } from "./ai-client.ts";
import type { AiService } from "./ai-flow.ts";
import type { Deps } from "./deps.ts";
import type { Extracted } from "./lib/ai/extract.ts";
import type { CheckAsk, MapAsk } from "./lib/ai/map.ts";
import type { AiFailCode, Step } from "./lib/ai/protocol.ts";
import { indexOf, type Lexicon, matchRow, type Row } from "./lib/health/ocr/loinc.ts";
import { REPORT_METRICS } from "./lib/health/ocr/metrics.ts";
import { candidatesFor, choicesOf, type Resolver, resolverOf, settle } from "./lib/health/ocr/resolve.ts";
import { groupRows } from "./lib/health/ocr/rows.ts";
import type { OcrLine } from "./lib/health/ocr/types.ts";
import { type Decoders, type Input, InputFail, readInput } from "./ocr-input.ts";

export type Stage = "reading" | "verifying" | "sending" | "saving";
export type Failure =
  | "cancelled"
  | "too_big"
  | "unsupported"
  | "unreadable"
  | "password"
  | "load"
  | "dup"
  | "empty"
  | "unconfigured"
  | "ai_failed"
  | "save";

type Outcome =
  | { ok: true; importId: number; items: number; matched: number; unnamed?: AiFailCode }
  | { ok: false; code: Failure; detail?: string; ai?: AiFailCode };

interface FlowDeps {
  db: Pick<Deps["db"], "rpc" | "longOp">;
  now(): number;
  ai: Pick<AiService, "read" | "map" | "check"> | null;
  decoders?: Decoders;
  cancelled?: () => boolean;
  signal?: AbortSignal;
  onStep?: (s: Step) => void;
}

/** 一页 PDF 文字层的行 → 全文：按行排，每行里的格子用空格隔开 */
export const pageText = (lines: readonly OcrLine[]): string =>
  groupRows(lines)
    .map((r) => r.cells.map((c) => c.text).join(" "))
    .join("\n");

const detailOf = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 300);

type Recognized = { ok: true; input: Input; got: Extracted; seen?: true } | { ok: false; code: Failure; detail?: string; ai?: AiFailCode };

async function recognize(d: FlowDeps, ai: Pick<AiService, "read">, input: Input, onStage: (s: Stage) => void): Promise<Recognized> {
  onStage("verifying");
  let got: Extracted;
  try {
    got = await ai.read(
      input.pages.map((p) => ("img" in p ? { img: p.img } : { text: pageText(p.lines) })),
      { onSending: () => onStage("sending"), ...(d.signal ? { signal: d.signal } : {}), ...(d.onStep ? { onStep: d.onStep } : {}) },
    );
  } catch (e) {
    if (d.cancelled?.()) return { ok: false, code: "cancelled" };
    return { ok: false, code: "ai_failed", detail: detailOf(e), ...(e instanceof AiError ? { ai: e.code } : {}) };
  }
  if (d.cancelled?.()) return { ok: false, code: "cancelled" };
  if (!got.items.length) return { ok: false, code: "empty" };
  return { ok: true, input, got };
}

const saveFailure = (e: unknown): Outcome => {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === "blob_dup") return { ok: false, code: "dup" };
  const why = e instanceof Error ? `${typeof code === "string" ? `${code}: ` : ""}${e.message}` : String(e);
  return { ok: false, code: "save", detail: why.slice(0, 300) };
};

type Named = { sure: string | null; lean: string | null };

const failOf = (e: unknown): AiFailCode => (e instanceof AiError ? e.code : "crash");

async function named(
  ai: Pick<AiService, "map" | "check"> | null | undefined,
  r: Resolver,
  rows: readonly Row[],
  learned: readonly (string | null)[],
  signal?: AbortSignal,
): Promise<{ picks: Named[]; failed?: AiFailCode }> {
  const out: Named[] = rows.map(() => ({ sure: null, lean: null }));
  if (!ai) return { picks: out };
  const asks: { i: number; ask: MapAsk }[] = [];
  for (const [i, row] of rows.entries()) {
    if (learned[i]) continue;
    const choices = choicesOf(r, candidatesFor(r, row));
    if (!choices.length) continue;
    const { name, analyte, panel, specimen, unit } = row;
    const ref = (row as { ref?: string }).ref;
    asks.push({
      i,
      ask: {
        name,
        unit,
        text: typeof row.v !== "number",
        choices,
        ...(analyte ? { analyte } : {}),
        ...(panel ? { panel } : {}),
        ...(specimen ? { specimen } : {}),
        ...(ref ? { ref } : {}),
      },
    });
  }
  if (!asks.length) return { picks: out };
  const report = rows.map((x) =>
    JSON.stringify({ name: x.name, ...(x.panel ? { panel: x.panel } : {}), ...(x.specimen ? { specimen: x.specimen } : {}) }),
  );
  let picks: (string | null)[];
  try {
    picks = await ai.map(
      asks.map((x) => x.ask),
      report,
      signal ? { signal } : {},
    );
  } catch (e) {
    return { picks: out, failed: failOf(e) };
  }
  const doubt: number[] = [];
  for (const [n, { i }] of asks.entries()) {
    const row = rows[i] as Row;
    const pick = picks[n];
    const got = pick ? settle(r, pick, row) : null;
    if (!pick || !got) continue;
    const lexicon = matchRow(r.index, row);
    const agree = lexicon === got.code && !r.index.terms.get(got.code)?.extra;
    out[i] = got.firm && agree ? { sure: got.code, lean: null } : { sure: null, lean: got.code };
    if (got.firm && !agree) doubt.push(i);
  }
  const asked = doubt.flatMap((i) => {
    const row = rows[i] as Row;
    const code = out[i]?.lean;
    const t = code ? r.index.terms.get(code) : undefined;
    if (!code || !t) return [];
    const { name, analyte, panel, specimen, unit } = row;
    const ask: CheckAsk = {
      name,
      unit,
      text: typeof row.v !== "number",
      term: { code, name: t.name, component: t.component, property: t.property, time: t.time, system: t.system, scale: t.scale },
      ...(analyte ? { analyte } : {}),
      ...(panel ? { panel } : {}),
      ...(specimen ? { specimen } : {}),
    };
    return [{ i, ask }];
  });
  if (!asked.length) return { picks: out };
  try {
    const same = await ai.check(
      asked.map((x) => x.ask),
      signal ? { signal } : {},
    );
    for (const [n, { i }] of asked.entries()) if (same[n]) out[i] = { sure: out[i]?.lean ?? null, lean: null };
  } catch (e) {
    return { picks: out, failed: failOf(e) };
  }
  return { picks: out };
}

type NamedItem = Omit<Extracted["items"][number], "analyte" | "page"> & { pre?: string; named?: string };

async function namesFor(
  d: Pick<FlowDeps, "signal"> & { db: { rpc: Pick<Deps["db"]["rpc"], "aliasCodes"> }; ai?: Pick<AiService, "map" | "check"> | null },
  got: Extracted,
): Promise<{ items: NamedItem[]; failed?: AiFailCode }> {
  const lex: Lexicon = (await import("./lib/health/ocr/loinc.json")).default;
  const r = resolverOf(indexOf(lex, REPORT_METRICS));
  const rows: Row[] = got.items.map(({ page: _page, unverified: _u, ...it }) => it);
  const learned = await d.db.rpc.aliasCodes({
    items: rows.map(({ name, unit, panel }) => ({ name, unit, ...(panel ? { panel } : {}) })),
  });
  const { picks, failed } = await named(d.ai, r, rows, learned, d.signal);
  const items = got.items.map(({ analyte, page: _page, ...it }, i) => {
    const { sure, lean } = picks[i] ?? { sure: null, lean: null };
    const pre = lean ?? matchRow(r.index, { ...it, ...(analyte ? { analyte } : {}) });
    return { ...it, ...(pre ? { pre } : {}), ...(sure ? { named: sure } : {}) };
  });
  return { items, ...(failed ? { failed } : {}) };
}

/**
 * Names again the parts of a report that still wait for review after the same file was sent again: the verified model
 * picks from the fresh reading, so a report first saved while the model was out can now be confirmed. When the model
 * fails nothing is renamed, so picks already settled stay. Returns the reports
 * waiting, empty when none does.
 */
export async function renamePending(
  d: Pick<FlowDeps, "signal"> & {
    db: { rpc: Pick<Deps["db"]["rpc"], "pendingOf" | "aliasCodes" | "renameReview"> };
    ai?: Pick<AiService, "map" | "check"> | null;
  },
  sha: string,
  got: Extracted,
): Promise<{ ids: number[]; failed?: AiFailCode }> {
  const ids = await d.db.rpc.pendingOf({ sha });
  if (!ids.length) return { ids };
  const { items, failed } = await namesFor(d, got);
  if (failed) return { ids, failed };
  if (d.signal?.aborted) return { ids };
  const picks = items.map(({ name, panel, named, pre }) => ({
    name,
    ...(panel ? { panel } : {}),
    ...(named ? { named } : {}),
    ...(pre ? { pre } : {}),
  }));
  for (const importId of ids) await d.db.rpc.renameReview({ importId, picks });
  return { ids, ...(failed ? { failed } : {}) };
}

/**
 * Files a recognized report for review. A row keeps the indicator the person confirmed for its name before; the rest go to
 * the verified model with their candidates, and its pick is taken when it passes the checks on LOINC's axes and either the
 * lexicon's own match for the row is the same hand-listed code or a second, focused question to the model confirms the
 * code's LOINC parts. Rows still open wait, preselected by that pick or the lexicon, until the person
 * confirms them; when a model call fails the report is still saved for review, and `unnamed` says why.
 */
export async function saveReport(
  d: Pick<FlowDeps, "now" | "signal"> & {
    db: { rpc: Pick<Deps["db"]["rpc"], "blobSeen" | "aliasCodes" | "ingestOcr">; longOp: Deps["db"]["longOp"] };
    ai?: Pick<AiService, "map" | "check"> | null;
  },
  file: { sha: string; scan: boolean },
  got: Extracted,
): Promise<Outcome> {
  try {
    if (await d.db.rpc.blobSeen({ sha: file.sha })) return { ok: false, code: "dup" };
    const { items, failed } = await namesFor(d, got);
    if (d.signal?.aborted) return { ok: false, code: "cancelled" };
    const at = got.day ? new Date(got.day.y, got.day.m - 1, got.day.d, 12).getTime() : d.now();
    const res = await d.db.longOp(() =>
      d.db.rpc.ingestOcr({
        sha: file.sha,
        source: file.scan ? "ai" : "ai-text",
        items,
        text: got.text.slice(0, 100_000),
        at,
        tz: -new Date(at).getTimezoneOffset(),
        dated: !!got.day,
      }),
    );
    return { ok: true, importId: res.importId, items: items.length, matched: res.matched, ...(failed ? { unnamed: failed } : {}) };
  } catch (e) {
    return saveFailure(e);
  }
}

/**
 * Reads a report file and has the verified AI recognize it, without saving anything. A file already imported is refused,
 * unless `again` is set: then it is read anyway and marked `seen`, and saving it later finds the earlier import.
 */
export async function readReport(d: FlowDeps, file: File, onStage: (s: Stage) => void, o: { again?: boolean } = {}): Promise<Recognized> {
  if (!d.ai) return { ok: false, code: "unconfigured" };
  const stop = () => d.cancelled?.() === true;
  let input: Input;
  onStage("reading");
  try {
    input = await readInput(file, d.decoders);
  } catch (e) {
    return stop() ? { ok: false, code: "cancelled" } : { ok: false, code: e instanceof InputFail ? e.code : "unreadable" };
  }
  if (stop()) return { ok: false, code: "cancelled" };
  let seen = false;
  try {
    seen = await d.db.rpc.blobSeen({ sha: input.sha });
  } catch (e) {
    const f = saveFailure(e);
    return f.ok ? { ok: false, code: "save" } : f;
  }
  if (seen && !o.again) return { ok: false, code: "dup" };
  if (stop()) return { ok: false, code: "cancelled" };
  const r = await recognize(d, d.ai, input, onStage);
  return r.ok && seen ? { ...r, seen: true } : r;
}

/** Reads a report file and sends it to the verified AI for recognition; the rows wait in review until the person confirms them. */
export async function importReport(d: FlowDeps, file: File, onStage: (s: Stage) => void): Promise<Outcome> {
  const r = await readReport(d, file, onStage);
  if (!r.ok) return r;
  onStage("saving");
  const saved = await saveReport(d, { sha: r.input.sha, scan: r.input.pages.some((p) => "img" in p) }, r.got);
  return d.cancelled?.() && !saved.ok ? { ok: false, code: "cancelled" } : saved;
}
