import { randomInt } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type Infer, s } from "@pol/app-kit";
import { scenarios, versions } from "./check.ts";
import { digest } from "./model.ts";
import { REPLY_STYLE_JUDGE_CALIBRATION } from "./upstream/reply-style.ts";

const manifestShape = s.object({
  commit: s.text(),
  ids: s.array(s.text()),
  fixtures: s.text(),
  trials: s.int(),
  judge: s.text(),
  suite: s.text(),
  extension: s.text(),
});
const receipt = s.object({
  model: s.text(),
  micros: s.int(),
  input: s.int(),
  output: s.int(),
  source: s.oneOf("provider", "rate estimate"),
});
const attempts = { is: (v: unknown): v is number => v === 1 || v === 2 };
const verdict = s.object({ pass: s.boolean(), reason: s.text(), attempts });
const calibrationShape = s.object({
  batch: s.text(),
  status: s.oneOf("ready"),
  calibration: s.array(s.object({ pass: s.boolean(), verdict })),
  receipts: s.array(receipt),
});
const time = { is: (v: unknown): v is number | null => v === null || (typeof v === "number" && v >= 0 && Number.isSafeInteger(v)) };
const rowShape = s.object({
  batch: s.text(),
  mode: s.oneOf("chat", "messages"),
  trial: s.int(),
  id: s.text(),
  generation: s.array(receipt),
  scoring: s.array(receipt),
  style: verdict,
  job: verdict,
  view: s.object({
    messages: s.array(s.text(200000)),
    pages: s.array(s.object({ title: s.text(), source: s.text() })),
    faults: s.array(s.text()),
    firstMs: time,
    substantiveMs: time,
    finishedMs: s.int(),
    sampleCut: s.boolean(),
    state: s.text(),
  }),
});
type Row = Infer<typeof rowShape>;
const cost = (receipts: readonly Infer<typeof receipt>[]) => receipts.reduce((sum, r) => sum + r.micros, 0);
const score = (r: Row) => !r.view.faults.length && r.style.pass && r.job.pass;
const times = (rows: Row[], key: "firstMs" | "substantiveMs" | "finishedMs") => {
  const values = rows
    .map((r) => r.view[key])
    .filter((ms): ms is number => ms !== null)
    .sort((a, b) => a - b);
  if (values.length < 10) return { values, insufficient: true };
  return { n: values.length, p50: values[Math.ceil(values.length * 0.5) - 1], p95: values[Math.ceil(values.length * 0.95) - 1] };
};
function summary(rows: Row[]) {
  const done = rows.filter((r) => r.view.state === "done");
  return {
    n: rows.length,
    combined: rows.filter(score).length,
    style: rows.filter((r) => r.style.pass).length,
    job: rows.filter((r) => r.job.pass).length,
    errors: rows.filter((r) => r.view.faults.length).length,
    firstMs: times(rows, "firstMs"),
    substantiveMs: times(rows, "substantiveMs"),
    finishedMs: times(rows, "finishedMs"),
    generationMicros: cost(rows.flatMap((r) => r.generation)),
    judgeMicros: cost(rows.flatMap((r) => r.scoring)),
    perCompletedMicros: done.length ? cost(done.flatMap((r) => r.generation)) / done.length : null,
  };
}
export function compare(manifest: unknown, anchors: unknown, lines: unknown[]) {
  const batch = digest(manifest);
  if (
    !manifestShape.is(manifest) ||
    manifest.judge !== versions.judge ||
    manifest.suite !== versions.suite ||
    manifest.extension !== versions.extension ||
    manifest.trials < 1 ||
    manifest.trials > 10
  )
    throw new Error("Incompatible run");
  const cases = scenarios.filter((s) => manifest.ids.includes(s.id));
  if (!cases.length || manifest.fixtures !== digest(cases) || cases.length !== manifest.ids.length) throw new Error("Fixture mismatch");
  if (
    !calibrationShape.is(anchors) ||
    anchors.batch !== batch ||
    anchors.calibration.length !== REPLY_STYLE_JUDGE_CALIBRATION.length ||
    anchors.calibration.some((x, i) => x.verdict.pass !== x.pass || x.pass !== REPLY_STYLE_JUDGE_CALIBRATION[i]?.pass) ||
    anchors.receipts.length !== anchors.calibration.reduce((n, x) => n + x.verdict.attempts, 0)
  )
    throw new Error("Uncalibrated judge");
  if (
    !lines.every(rowShape.is) ||
    lines.length !== cases.length * 2 * manifest.trials ||
    lines.some((r) => r.batch !== batch || !r.generation.length || r.scoring.length !== r.style.attempts + r.job.attempts)
  )
    throw new Error("Incomplete evidence");
  const subjects = lines.flatMap((r) => r.generation);
  const judges = [...anchors.receipts, ...lines.flatMap((r) => r.scoring)];
  for (const receipts of [subjects, judges])
    if (new Set(receipts.map((r) => r.model)).size !== 1 || receipts.some((r) => r.micros < 0 || r.input <= 0 || r.output < 0))
      throw new Error("Inconsistent model or fee");
  const pairs = cases.flatMap((c) =>
    Array.from({ length: manifest.trials }, (_, i) => {
      const rows = lines.filter((r) => r.id === c.id && r.trial === i + 1);
      const chat = rows.find((r) => r.mode === "chat"),
        messages = rows.find((r) => r.mode === "messages");
      if (!chat || !messages) throw new Error("Unpaired replies");
      return { id: c.id, trial: i + 1, chat, messages };
    }),
  );
  function group(selected: typeof pairs) {
    const wins = selected.filter((p) => score(p.messages) && !score(p.chat)).length;
    const losses = selected.filter((p) => score(p.chat) && !score(p.messages)).length;
    return {
      chat: summary(selected.map((p) => p.chat)),
      messages: summary(selected.map((p) => p.messages)),
      wins,
      losses,
      ties: selected.length - wins - losses,
    };
  }
  const zh = pairs.filter((p) => p.id.includes("-zh-"));
  const blind = zh
    .filter((p) => p.trial === 1)
    .map(({ id, chat, messages }) => {
      const question = cases.find((c) => c.id === id);
      const sides = randomInt(2) ? [chat, messages] : [messages, chat];
      return {
        item: {
          ask: question?.ask,
          chat: question?.chat,
          choices: sides.map(({ view: v }) => ({ messages: v.messages, pages: v.pages, firstMs: v.firstMs, finishedMs: v.finishedMs })),
        },
        key: { id, order: sides.map((r) => r.mode) },
      };
    });
  const report = {
    subject: subjects[0]?.model,
    judge: judges[0]?.model,
    batch,
    calibrationMicros: cost(anchors.receipts),
    totalMicros: cost(subjects) + cost(judges),
    receiptCount: subjects.length + judges.length,
    estimatedReceipts: [...subjects, ...judges].filter((r) => r.source === "rate estimate").length,
    all: group(pairs),
    zh: group(zh),
    en: group(pairs.filter((p) => !zh.includes(p))),
    slow: group(pairs.filter((p) => p.chat.view.finishedMs > 12000)),
    cases: pairs.map(({ id, trial, chat, messages }) => ({
      id,
      trial,
      chat: score(chat),
      messages: score(messages),
      manual: chat.view.sampleCut || messages.view.sampleCut || score(chat) !== score(messages),
    })),
  };
  return { report, blind };
}
if (import.meta.main) {
  const {
    values: { paired, out },
  } = parseArgs({ options: { paired: { type: "string" }, out: { type: "string" } } });
  if (!paired || !out) throw new Error("Use --paired <run> --out <new review directory>");
  const read = (name: string) => readFileSync(join(paired, name), "utf8");
  const { report, blind } = compare(
    JSON.parse(read("manifest.json")),
    JSON.parse(read("calibration.json")),
    read("runs.jsonl")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  );
  mkdirSync(out, { mode: 0o700 });
  const write = (name: string, value: string) => writeFileSync(join(out, name), value, { mode: 0o600, flag: "wx" });
  write("comparison.json", JSON.stringify(report, null, 2));
  write(
    "blind.json",
    JSON.stringify(
      blind.map((x) => x.item),
      null,
      2,
    ),
  );
  write(
    "key.json",
    JSON.stringify(
      blind.map((x) => x.key),
      null,
      2,
    ),
  );
  const { all } = report;
  write(
    "comparison.md",
    [
      "# Reply comparison",
      "",
      `${all.wins} wins, ${all.losses} losses and ${all.ties} ties for short texts.`,
      "",
      "|Mode|Runs|Style|Task|Combined|Delivery errors|",
      "|---|---:|---:|---:|---:|---:|",
      ...(["chat", "messages"] as const).map((k) => {
        const r = all[k];
        return `| ${k} | ${r.n} | ${r.style} | ${r.job} | ${r.combined} | ${r.errors} |`;
      }),
      "",
      `Model fees including calibration total USD ${(report.totalMicros / 1e6).toFixed(6)}. Of ${report.receiptCount} receipts, ${report.estimatedReceipts} use rate estimates. Tools ran locally.`,
      "",
      "See comparison.json for language splits, timing, fees and per-trial decisions. Review blind.json before opening key.json.",
      "",
    ].join("\n"),
  );
  console.log(all);
}
