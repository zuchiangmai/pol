// Commit messages are written in English, all of them: a word of the
// interface is said in English too ("Settings", not its Chinese). Checks the
// commits this branch has that origin/main does not (AGENTS.md "约定"), so
// that a message is put right before it is pushed. Run by `npm run verify`.
//
//   node scripts/check-commits.ts

import { execFileSync } from "node:child_process";
import { join } from "node:path";

/** Han, kana, Hangul, and the full-width forms and punctuation that come with them. */
const NOT_ENGLISH = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;

/** What is wrong with each message: its first line and the first character that is not English. */
export function check(messages: readonly { readonly id: string; readonly text: string }[]): string[] {
  return messages.flatMap(({ id, text }) => {
    const found = text.match(NOT_ENGLISH);
    return found ? [`${id} "${text.split("\n")[0]?.slice(0, 60)}": says "${found[0]}"; write the whole message in English`] : [];
  });
}

/** The messages of the commits `ref` has that `base` does not; none when `base` is not known here. */
export function messagesSince(root: string, base: string, ref = "HEAD"): { id: string; text: string }[] {
  let out: string;
  try {
    out = execFileSync("git", ["-C", root, "log", "--format=%h%x00%B%x01", `${base}..${ref}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return [];
  }
  return out
    .split("\x01")
    .map((s) => s.replace(/^\n/, ""))
    .filter((s) => s.includes("\x00"))
    .map((s) => {
      const [id = "", text = ""] = s.split("\x00");
      return { id, text: text.trim() };
    });
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  const messages = messagesSince(root, "origin/main");
  const problems = check(messages);
  for (const problem of problems) console.error(`BAD ${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(`ok  the ${messages.length} commit message(s) not on origin/main are in English`);
}
