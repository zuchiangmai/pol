import { domain, lang } from "@pol/locale/words";
import type { Deps } from "../deps.ts";
import { readReport } from "../ocr/ocr-flow.ts";
import { failText } from "../ocr/ocr-import.tsx";
import { heardOf } from "../room/room-flow.ts";
import type { Msg } from "./chat-blocks.ts";
import type { Block } from "./chat-flow.ts";
import { historyOf, runTurn } from "./chat-flow.ts";
import { reportData } from "./chat-report.ts";

const t = domain("health");

export const turnDeps = (deps: Deps) => ({
  ai: deps.ai,
  db: deps.db.rpc,
  heard: async () => heardOf(await deps.room.stays()),
  now: deps.now,
  lang: lang(),
});

export async function explain(deps: Deps, file: File, asked: Msg[], ctl: AbortController): Promise<Block[]> {
  const usable = !!(await deps.ai.usable().catch(() => null));
  const r = await readReport(
    {
      db: deps.db,
      now: deps.now,
      ai: usable ? deps.ai : null,
      signal: ctl.signal,
      cancelled: () => ctl.signal.aborted,
      onStep: (s) => deps.chat.step(ctl, s),
    },
    file,
  );
  if (!r.ok) {
    const why = r.code === "empty" ? t("No test results were found in this file.") : failText(r.code, r.ai) || t("Stopped");
    return [{ type: "notice", text: why, failed: true }];
  }
  const scan = r.input.pages.some((p) => "img" in p);
  const card: Block = { type: "report", name: file.name, sha: r.input.sha, scan, got: r.got };
  const before: Block[] = r.seen
    ? [{ type: "notice", text: t("You uploaded this report before. It is read again; saving it will not record anything twice.") }]
    : [];
  deps.chat.again(ctl, [card, ...before]);
  const blocks = await runTurn(
    turnDeps(deps),
    historyOf(asked),
    reportData(file.name, r.got, scan),
    (l) => deps.chat.live(ctl, { ...l, blocks: [card, ...before, ...l.blocks] }),
    ctl.signal,
    (s) => deps.chat.step(ctl, s),
    { kind: "report", scan, got: r.got },
  );
  const cut: Block[] =
    r.input.total > r.input.pages.length
      ? [
          {
            type: "notice",
            text: t("This file has {total} pages; only the first {n} were read. Upload the rest separately.", {
              total: r.input.total,
              n: r.input.pages.length,
            }),
          },
        ]
      : [];
  return [card, ...before, ...cut, ...blocks];
}
