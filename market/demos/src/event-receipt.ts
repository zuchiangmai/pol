import { hashCommandInput, s, sanitizeFeedback } from "@pol/app-kit";
import type { DemosCtx } from "./bus.ts";
import { currentHistory } from "./history.ts";
import { type CardSnapshot, currentCardScope } from "./interaction-loop.ts";
import { type DemosReceipt, type DemosSnapshot, eventReceiptCode } from "./model.ts";
import { LOCAL_RECEIPTS_STORE_TYPE } from "./operations.ts";

const eventView = s.object({
  id: s.text(256),
  code: s.text(120),
  view: s.object({
    role: s.string(),
    phase: s.oneOf("before", "day", "after", "cancelled"),
    access: s.object({ canView: s.boolean() }),
    event: s.object({
      key: s.object({ city: s.text(256), event: s.text(256) }),
      title: s.text(128),
      scope: s.oneOf("public", "polis", "link"),
      review: s.oneOf("", "ok"),
    }),
  }),
});

export function asksAboutReceipt(text: string, apps: readonly string[] | undefined) {
  if (apps?.length) return apps.length === 1 && apps[0] === "events";
  return (
    /(?:活动|活動|回执|回執|イベント|행사|กิจกรรม|\b(?:events?|receipt|evento|événement)\b)/iu.test(text) &&
    /(?:名称|名稱|标题|標題|编号|編號|短码|短碼|状态|狀態|提交|发布|發佈|取消|刚才|剛才|上次|回执|回執|番号|名前|제목|번호|รหัส|ชื่อ|\b(?:name|code|id|title|status|receipt|last|published|cancelled|created|código|nombre|nom|titre)\b)/iu.test(
      text,
    )
  );
}

export function latestEventReceipt(view: CardSnapshot & Pick<DemosSnapshot, "receipts" | "cityClosed">, bot: string, job: string) {
  const scope = currentCardScope(view);
  if (!scope || view.cityClosed || scope.job !== job || scope.bot !== bot) return;
  return view.receipts.find(
    (r) =>
      !r.pending &&
      r.outcome !== "declined" &&
      r.outcome !== "waiting" &&
      r.by === scope.owner &&
      r.scope === "self" &&
      r.bot === bot &&
      r.job === job &&
      r.kind === "plugin_actions" &&
      r.target === "plugin_command" &&
      r.targetKeys[0] === "events.create",
  );
}

export async function readEventReceipt(
  ctx: Pick<DemosCtx, "data" | "commandBus">,
  city: string,
  receipt: DemosReceipt,
  current: () => boolean,
) {
  const bus = ctx.commandBus;
  const { job, bot, by: me, deliverableId: deliverable, targetKeys } = receipt;
  const action = targetKeys[1];
  const code = eventReceiptCode(targetKeys[2]);
  if (!bus || !bot || !action || !code || receipt.pending || !current()) return;
  const rows = await ctx.data.read(LOCAL_RECEIPTS_STORE_TYPE);
  const saved = rows.find((row) => row.key === receipt.key)?.value;
  const key = `operation.${hashCommandInput({ city, me, job, deliverable, action })}`;
  const op = rows.find((row) => row.key === key)?.value;
  if (
    !saved ||
    !currentHistory(saved, city) ||
    saved.by !== me ||
    saved.bot !== bot ||
    saved.job !== job ||
    saved.scope !== "self" ||
    saved.deliverableId !== deliverable ||
    !Array.isArray(saved.targetKeys) ||
    saved.targetKeys[0] !== "events.create" ||
    saved.targetKeys[1] !== action ||
    saved.targetKeys[2] !== code ||
    op?.confirmed !== true ||
    !Array.isArray(op.keys) ||
    !op.keys.includes(receipt.key) ||
    !current()
  )
    return;
  const show = (await bus.describeApp("events"))?.commands.show;
  if (show?.effect !== "read" || show.confirm || show.args.fields?.event?.type !== "string" || !current()) return;
  const result = await bus.invoke("events", "show", { event: code });
  if (!current() || !result.ok || !eventView.is(result.data) || result.data.code !== code) return;
  const { id, view } = result.data;
  const { event, phase } = view;
  if (!view.access.canView || view.role !== "host" || event.key.city !== city || event.key.event !== id) return;
  const status = phase === "cancelled" ? "cancelled" : phase === "after" ? "ended" : receipt.outcome === "partial" ? "partial" : "created";
  const entry = sanitizeFeedback({
    app: "events",
    command: "show",
    phase: "succeeded",
    values: { title: event.title },
    result: { code, status },
  });
  if (!entry?.values?.title || !entry.result?.code) return;
  return JSON.stringify({ bot, job, entries: [entry] });
}
