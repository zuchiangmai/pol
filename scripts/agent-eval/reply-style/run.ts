import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { scenarios, versions } from "./check.ts";
import { budget, digest, endpoint, grade, type Receipt } from "./model.ts";
import { type Mode, runPol } from "./pol.ts";
import {
  observe,
  REPLY_STYLE_JUDGE_CALIBRATION,
  type ReplyStyleScenario,
  replyStyleJudge,
  savedPages,
  visibleReplies,
} from "./upstream/reply-style.ts";

export function schedule(cases: ReplyStyleScenario[], trials: number) {
  return Array.from({ length: trials }, (_, idx) =>
    cases.map((item, num) => {
      const modes: Mode[] = (idx + num) % 2 === 0 ? ["chat", "messages"] : ["messages", "chat"];
      return { scenario: item, trial: idx + 1, modes };
    }),
  ).flat();
}

export async function run(args: string[]) {
  const string = { type: "string" } as const;
  const flag = { type: "boolean" } as const;
  const { values: v } = parseArgs({
    args,
    options: {
      "dry-run": flag,
      live: flag,
      out: string,
      model: string,
      judge: string,
      "budget-usd": string,
      "max-requests": string,
      parallel: string,
      trials: string,
      case: string,
      modes: string,
    },
  });
  const trials = Number(v.trials ?? 2),
    parallel = Number(v.parallel ?? 1);
  const cases = v.case ? scenarios.filter((s) => s.id === v.case) : scenarios;
  if (
    !v.out ||
    !cases.length ||
    [v.live, v["dry-run"]].filter(Boolean).length !== 1 ||
    (v.modes ?? "chat,messages") !== "chat,messages" ||
    !Number.isInteger(trials) ||
    trials < 1 ||
    trials > 10 ||
    !Number.isInteger(parallel) ||
    parallel < 1 ||
    parallel > 4
  )
    throw new Error("Choose --dry-run or --live, a new --out path, 1–10 trials, 1–4 parallel pairs and valid cases");
  const folder = v.out;
  mkdirSync(folder, { mode: 0o700 });
  const save = (name: string, data: unknown) =>
    writeFileSync(join(folder, name), JSON.stringify(data, null, 2), { flag: "wx", mode: 0o600 });
  const pairs = schedule(cases, trials);
  const n = pairs.length * 2;
  const plan = {
    ...versions,
    commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: import.meta.dirname, encoding: "utf8" }).trim(),
    fixtures: digest(cases),
    trials,
    parallel,
    ids: cases.map((s) => s.id),
    tasks: n,
    expectedVerdicts: n * 2,
    anchors: REPLY_STYLE_JUDGE_CALIBRATION.length,
  };
  if (v["dry-run"]) {
    save("manifest.json", { ...plan, status: "notRun" });
    console.log({ ...plan, status: "notRun" });
    return;
  }
  const subject = endpoint(v.model ?? ""),
    judge = endpoint(v.judge ?? "", true);
  const usd = Number(v["budget-usd"]),
    maxRequests = Number(v["max-requests"] ?? n * 12 + 14);
  const funds = budget(usd, maxRequests);
  const manifest = { ...plan, subject: subject.settings, judgeSettings: judge.settings, usd, maxRequests };
  const batch = digest(manifest);
  save("manifest.json", manifest);
  const check = async (input: Parameters<typeof grade>[0], receipts: Receipt[], signal: AbortSignal) =>
    grade(input, (req) => funds.request(judge, { ...req, signal }, receipts));
  const calibration = [];
  const receipts: Receipt[] = [];
  let status = "notRun";
  try {
    for (const { input, pass } of REPLY_STYLE_JUDGE_CALIBRATION) {
      const verdict = await check(input, receipts, AbortSignal.timeout(100000));
      calibration.push({ pass, verdict });
      console.log("Calibration", calibration.length, verdict.pass === pass ? "ok" : "miss");
    }
    if (!calibration.every((a) => a.verdict.pass === a.pass) || new Set(receipts.map((r) => r.model)).size !== 1)
      throw new Error("Calibration failed. Scoring disabled.");
    status = "ready";
  } finally {
    save("calibration.json", { batch, status, calibration, receipts });
  }
  const write = (data: unknown) => appendFileSync(join(folder, "runs.jsonl"), `${JSON.stringify(data)}\n`, { mode: 0o600 });
  let finished = 0;
  let failed = false;
  async function worker() {
    while (!failed) {
      const pair = pairs.shift();
      if (!pair) return;
      const { scenario, trial, modes } = pair;
      funds.check(subject.maxMicros * 2 + judge.maxMicros * 4, 6);
      for (const mode of modes) {
        const generation: Receipt[] = [];
        const scoring: Receipt[] = [];
        const base = { id: scenario.id, trial, mode, batch, generation, scoring };
        const signal = AbortSignal.timeout(240000);
        let view: Awaited<ReturnType<typeof runPol>> | undefined;
        try {
          view = await runPol(
            scenario,
            mode,
            { provider: "Model", model: subject.settings.model, chat: (req) => funds.request(subject, req, generation) },
            signal,
          );
          const evidence = { messages: view.messages, text: "", pages: view.pages };
          const { "does-the-job": task, ...flags } = observe(scenario, evidence);
          const style = await check(replyStyleJudge(scenario, visibleReplies(evidence), savedPages(evidence)), scoring, signal);
          const job = await check(task, scoring, signal);
          write({ ...base, view, flags, style, job });
          console.log(++finished, n, scenario.id, trial, mode, view.state, view.faults, style.pass, job.pass);
        } catch (error) {
          failed = true;
          write({ ...base, view, error: signal.aborted ? "timeout" : "incomplete evidence" });
          throw error;
        }
      }
    }
  }
  const results = await Promise.allSettled(Array.from({ length: parallel }, worker));
  for (const result of results) if (result.status === "rejected") throw result.reason;
}
if (import.meta.main) await run(process.argv.slice(2));
