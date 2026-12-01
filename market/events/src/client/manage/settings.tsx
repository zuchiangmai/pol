import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { Ban, CopyPlus, RotateCcw, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Ev, EvFields } from "../../model.ts";
import type { PageProps } from "../event.tsx";
import { evSlug } from "../kit.ts";
import { over } from "../lib/ev.ts";
import { Options, type Opts } from "../options.tsx";
import type { Run } from "../parts.tsx";
import { Panel, Row } from "./ui.tsx";

const WAIT = 800;

/** Combined event settings tab holding activity options, duplication, and lifecycle actions. */
export function Settings(props: PageProps): ReactNode {
  const { k, e, m, run } = props;
  const { t } = k;
  const [v, setV] = useState<Opts>({ plan: e.plan, approve: e.approve, checkin: e.checkin, live: !!e.live });
  useEffect(() => setV({ plan: e.plan, approve: e.approve, checkin: e.checkin, live: !!e.live }), [e.plan, e.approve, e.checkin, e.live]);
  const now = useRef({ e, run, k });
  now.current = { e, run, k };
  const pending = useRef<Opts | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flush = (): void => {
    clearTimeout(timer.current);
    const next = pending.current;
    pending.current = null;
    if (!next) return;
    const { e, run, k } = now.current;
    const diff: { -readonly [K in keyof EvFields]: EvFields[K] } = {};
    if (next.plan !== e.plan) diff.plan = next.plan;
    if (next.approve !== e.approve) diff.approve = next.approve;
    if ((next.checkin ?? "off") !== e.checkin) diff.checkin = next.checkin ?? "off";
    if (!!next.live !== !!e.live) diff.live = !!next.live;
    if (Object.keys(diff).length) run(() => k.a.edit(e, diff))();
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => () => flushRef.current(), []);
  const save = (next: Opts): void => {
    const quick = next.approve !== v.approve || (next.checkin ?? "off") !== (v.checkin ?? "off") || !!next.live !== !!v.live;
    setV(next);
    pending.current = next;
    clearTimeout(timer.current);
    if (quick) flush();
    else timer.current = setTimeout(flush, WAIT);
  };
  const rows = m !== "after" || removable(e);
  return (
    <section className="ev-settings-tab">
      <Panel title={t("活动选项")}>
        <Options t={t} value={v} onChange={save} />
      </Panel>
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

export function CopyEvent({ k, e }: PageProps): ReactNode {
  const { t } = k;
  return (
    <Row
      icon={<CopyPlus aria-hidden />}
      title={t("复制活动")}
      sub={t("带上议程、其他发起人、封面、计划人数、审批设置和标签；不带名单")}
      onClick={() => k.go(`/events/new/copy/${evSlug(k, e)}`)}
    />
  );
}

export function Restore({ k, e, now, run }: PageProps): ReactNode {
  const { t } = k;
  const [busy, go] = useBusy(run);
  if (over(e, now)) return <Row icon={<RotateCcw aria-hidden />} title={t("活动已关闭")} sub={t("已过结束时间，不能恢复")} />;
  return (
    <Row
      icon={<RotateCcw aria-hidden />}
      title={t("活动已关闭")}
      sub={t("结束以前可以恢复")}
      action={
        <Button variant="primary" disabled={busy} onClick={go(() => k.a.state(e, "upcoming"))}>
          {busy ? t("正在恢复…", { $ctx: "按钮：正在恢复这一场，按不了" }) : t("恢复活动")}
        </Button>
      }
    />
  );
}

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
      title={t("关闭活动")}
      sub={t("停止报名并从日历撤下；结束以前可以重新开启")}
      action={
        <AlertDialog
          trigger={
            <Button variant="danger" disabled={busy}>
              {busy ? t("正在关闭…") : t("关闭活动")}
            </Button>
          }
          title={t("关闭「{title}」？", { title })}
          cancelLabel={t("返回")}
          actionLabel={t("关闭活动")}
          danger
          onAction={go(() => k.a.state(e, "cancelled"))}
        />
      }
    />
  );
}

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
