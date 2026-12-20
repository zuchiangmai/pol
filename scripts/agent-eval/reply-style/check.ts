import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  observe,
  REPLY_STYLE_FIXTURE_VERSION,
  REPLY_STYLE_JUDGE_CALIBRATION,
  REPLY_STYLE_JUDGE_VERSION,
  type ReplyStyleScenario,
  SCENARIOS,
  savedPages,
  visibleReplies,
} from "./upstream/reply-style.ts";

function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).every((k) => keys.includes(k));
}

const text = (x: unknown): x is string => typeof x === "string" && x.trim().length > 0;

function valid(x: unknown): x is ReplyStyleScenario {
  if (
    !fields(x, ["id", "ask", "purpose", "need", "chat", "computerFiles"]) ||
    !text(x.id) ||
    !/^reply-style-file-[a-z0-9-]+$/.test(x.id) ||
    ![x.ask, x.need, x.purpose].every(text)
  )
    return false;
  if (
    x.chat !== undefined &&
    (!Array.isArray(x.chat) || !x.chat.every((m) => fields(m, ["role", "text"]) && (m.role === "user" || m.role === "bot") && text(m.text)))
  )
    return false;
  if (x.computerFiles === undefined) return true;
  if (!Array.isArray(x.computerFiles) || !x.computerFiles.length) return false;
  const names = new Set<string>();
  for (const file of x.computerFiles) {
    if (
      !fields(file, ["path", "content"]) ||
      !text(file.path) ||
      typeof file.content !== "string" ||
      !file.path.split("/").every((p) => /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(p)) ||
      names.has(file.path)
    )
      return false;
    names.add(file.path);
  }
  return true;
}

export function parseCases(contents: string): ReplyStyleScenario[] {
  const items: unknown = contents.trimStart().startsWith("[")
    ? JSON.parse(contents)
    : contents
        .trim()
        .split("\n")
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line));
  if (!Array.isArray(items) || !items.length || !items.every(valid)) throw new Error("Invalid reply scenario");
  if (new Set(items.map((c) => c.id)).size !== items.length) throw new Error("Duplicate reply scenario");
  return items;
}

export const chinese = parseCases(readFileSync(join(import.meta.dirname, "fixtures/zh-v1.jsonl"), "utf8"));
export const scenarios = [...SCENARIOS, ...chinese];
export const versions = { suite: REPLY_STYLE_FIXTURE_VERSION, judge: REPLY_STYLE_JUDGE_VERSION, extension: "zh-v1" };
const exampleScenario = scenarios[0];
if (!exampleScenario) throw new Error("Empty suite");
if (import.meta.main) {
  if (process.argv.slice(2).join(" ") !== "--offline") throw new Error("Use --offline");
  const example = {
    text: "",
    messages: ["I will check.", "", "Here is the schedule."],
    pages: [{ title: "Week", source: "Monday through Sunday" }],
  };
  console.log(
    JSON.stringify(
      {
        versions,
        en: SCENARIOS.length,
        zh: chinese.length,
        calibration: REPLY_STYLE_JUDGE_CALIBRATION.length,
        models: "notRun",
        sample: {
          messages: visibleReplies(example),
          pages: savedPages(example),
          observations: Object.keys(observe(exampleScenario, example)),
        },
      },
      null,
      2,
    ),
  );
}
