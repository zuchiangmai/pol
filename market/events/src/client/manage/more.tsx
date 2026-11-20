/* 管理 · 更多（spec #350 的 B6）：复制活动；取消、结束以前恢复；删除（ev/state 的 removed，不能恢复）。
   复制是一行按钮，去新建页（events/new/copy/<一场>），表上照这一场填好，按发布（或提交审核）才建（见 new.tsx）。
   删除只给还没发布过（Ev 的 everListed：属于城、还在待审核或已退回、没进过日历）、名单上没人（已报名、待审批、签了到的，未通过的不算）的；
   发布过的只能取消，结束以前能恢复。取消、删除先问一句（部件库的 AlertDialog）。这只是界面上给不给，折叠和服务器的规矩不变。
   黑客松不再从这里进（负责人 2026-11-06），hack 应用和它的记录照旧 */
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { Ban, CopyPlus, RotateCcw, Trash2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { Ev } from "../../model.ts";
import type { PageProps } from "../event.tsx";
import { over } from "../lib/ev.ts";
import type { Run } from "../parts.tsx";
import { Panel, Row } from "./ui.tsx";

export function More(props: PageProps): ReactNode {
  /* pol: this card has no heading: each row names itself, and a published event offers only cancelling (no 删除).
     An ended event that cannot be deleted has nothing for the card, and no card is drawn */
  const rows = props.m !== "after" || removable(props.e);
  return (
    <section className="ev-more-tab">
      <Panel>
        <CopyEvent {...props} />
      </Panel>
      {rows ? (
        <Panel>
          <States {...props} />
          <Remove {...props} />
        </Panel>
      ) : null}
    </section>
  );
}

/* pol: while an action that writes is under way, its button says so and cannot be pressed again, until the app has
   read its record back (the model's state resolves then) */
function useBusy(run: Run): readonly [boolean, (fn: () => Promise<unknown>) => () => void] {
  const [busy, setBusy] = useState(false);
  const go = (fn: () => Promise<unknown>): (() => void) =>
    run(async () => {
      setBusy(true);
      try {
        await fn();
      } finally {
        setBusy(false);
      }
    });
  return [busy, go] as const;
}

/* 复制活动：一行按钮，去照这一场填好的新建页（new.tsx），在那里改好再发布 */
export function CopyEvent({ k, e }: PageProps): ReactNode {
  const { t } = k;
  return (
    <Row
      icon={<CopyPlus aria-hidden />}
      title={t("复制活动")}
      sub={t("带上议程、其他主办、封面、计划人数、审批设置和标签；不带名单")}
      onClick={() => k.go(`/events/new/copy/${e.id}`)}
    />
  );
}

/* 取消了的：结束以前能恢复（lib/ev.ts 的 over）；概览上也有这一行 */
export function Restore({ k, e, now, run }: PageProps): ReactNode {
  const { t } = k;
  const [busy, go] = useBusy(run);
  if (over(e, now)) return <Row icon={<RotateCcw aria-hidden />} title={t("已取消")} sub={t("已过结束时间，不能恢复")} />;
  return (
    <Row
      icon={<RotateCcw aria-hidden />}
      title={t("已取消")}
      sub={t("结束以前可以恢复")}
      action={
        <Button variant="primary" disabled={busy} onClick={go(() => k.a.state(e, "upcoming"))}>
          {busy ? t("正在恢复…", { $ctx: "按钮：正在恢复这一场，按不了" }) : t("恢复活动")}
        </Button>
      }
    />
  );
}

/* 取消（先问一句）；取消了的给恢复。pol: the row says what cancelling does; the dialog asks only (it does not say it again) */
export function States(props: PageProps): ReactNode {
  const { k, e, m, run } = props;
  const { t } = k;
  const [busy, go] = useBusy(run);
  if (m === "cancelled") return <Restore {...props} />;
  if (m === "after") return null;
  const title = e.title || t("未命名");
  return (
    <Row
      icon={<Ban aria-hidden />}
      tone="danger"
      title={t("取消活动")}
      sub={t("报名的人会看到已取消；结束以前可以恢复")}
      action={
        <AlertDialog
          trigger={
            <Button variant="danger" disabled={busy}>
              {busy ? t("正在取消…", { $ctx: "按钮：正在取消这一场，按不了" }) : t("取消活动")}
            </Button>
          }
          title={t("取消「{title}」？", { title })}
          cancelLabel={t("返回")}
          actionLabel={t("取消活动")}
          danger
          onAction={go(() => k.a.state(e, "cancelled"))}
        />
      }
    />
  );
}

/* 删除：还没发布过、名单上没人（未通过的不算）才有这一行；删了回到活动首页 */
export const removable = (e: Ev): boolean => !e.everListed && ![...e.people.values()].some((p) => p.status !== "rejected");

export function Remove({ k, e, run }: PageProps): ReactNode {
  const { t } = k;
  if (!removable(e)) return null;
  const title = e.title || t("未命名");
  return (
    <Row
      icon={<Trash2 aria-hidden />}
      tone="danger"
      title={t("删除活动")}
      sub={t("删除后无法恢复")}
      action={
        <AlertDialog
          trigger={<Button variant="danger">{t("删除", { $ctx: "按钮：删除这一场，不能恢复" })}</Button>}
          title={t("删除「{title}」？", { title })}
          description={t("删除后无法恢复")}
          cancelLabel={t("取消")}
          actionLabel={t("删除", { $ctx: "按钮：删除这一场，不能恢复" })}
          danger
          onAction={run(async () => {
            await k.a.state(e, "removed");
            k.go("/events");
          })}
        />
      }
    />
  );
}
