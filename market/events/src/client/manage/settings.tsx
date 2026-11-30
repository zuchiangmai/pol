import { CAPABILITY_IDS, type CapabilityId } from "@pol/app-kit";
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { Unsent } from "@pol/ui-kit/unsent";
import { Ban, CopyPlus, PenLine, RotateCcw, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  type ActionOutcome,
  type CheckinMode,
  type Ev,
  type EventSlotOwner,
  eventPhase,
  eventRole,
  type SaveRulesInput,
  slotOwnerOf,
} from "../../model.ts";
import { CapabilityList } from "../capabilities.tsx";
import type { PageProps } from "../event.tsx";
import { HostList } from "../hosts.tsx";
import { CAPABILITY_META, capabilityOn, capabilityStatuses, installAddress } from "../jit.ts";
import type { Kit } from "../kit.ts";
import { over } from "../lib/ev.ts";
import { Options, type Opts } from "../options.tsx";
import type { Run } from "../parts.tsx";
import { Panel, Row } from "./ui.tsx";

const WAIT = 800;

type Patch = { -readonly [K in keyof SaveRulesInput["patch"]]: SaveRulesInput["patch"][K] };

const said = (k: Kit, out: ActionOutcome): boolean => {
  if (!out.ok) k.toast(k.t(out.error.messageKey), true);
  return out.ok;
};

/** The settings tab: the rules, the capabilities switched on for this event, its collaborators, copying and its lifecycle. */
export function Settings(props: PageProps): ReactNode {
  const { k, e, m } = props;
  const { t } = k;
  const rows = m !== "after" || removable(e);
  return (
    <section className="ev-settings-tab">
      <Panel title={t("报名规则")}>
        <Rules {...props} />
      </Panel>
      <Panel title={t("本场启用")}>
        <Capabilities {...props} />
      </Panel>
      <Panel title={t("协作者")}>
        <HostList {...props} />
        <Row
          icon={<PenLine aria-hidden />}
          title={t("记录员")}
          {...(e.crew.length ? { sub: t("记录员 {n} 人", { n: e.crew.length }) } : {})}
          onClick={() => k.open({ kind: "people", e, key: "crew" })}
        />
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

function useSaveRules(k: Kit, e: Ev, run: Run): (patch: Patch, refused?: () => void) => void {
  const now = useRef({ k, e, run });
  now.current = { k, e, run };
  return useMemo(
    () =>
      (patch: Patch, refused?: () => void): void => {
        const { k, e, run } = now.current;
        void run(async () => {
          if (!said(k, await k.a.saveRules({ key: { city: e.polis, event: e.id }, patch }))) refused?.();
        })();
      },
    [],
  );
}

function Rules({ k, e, run }: PageProps): ReactNode {
  const [v, setV] = useState<Opts>({ plan: e.plan, approve: e.approve });
  useEffect(() => setV({ plan: e.plan, approve: e.approve }), [e.plan, e.approve]);
  const saveRules = useSaveRules(k, e, run);
  const pending = useRef<number | null | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flush = (): void => {
    clearTimeout(timer.current);
    const plan = pending.current;
    pending.current = undefined;
    if (plan !== undefined) saveRules({ plan });
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => () => flushRef.current(), []);
  const save = (next: Opts): void => {
    setV(next);
    if (next.approve !== v.approve) saveRules({ approve: next.approve });
    if (next.plan === v.plan) return;
    pending.current = next.plan;
    clearTimeout(timer.current);
    if ((next.plan === null) !== (v.plan === null)) flush();
    else timer.current = setTimeout(flush, WAIT);
  };
  return (
    <>
      <Unsent pending={e.pending} />
      <Options t={k.t} value={v} onChange={save} />
    </>
  );
}

function Capabilities({ k, e, now, run }: PageProps): ReactNode {
  const { t } = k;
  const saveRules = useSaveRules(k, e, run);
  const [shown, setShown] = useState<Readonly<Partial<Record<CapabilityId, boolean>>>>({});
  const [checkin, setCheckin] = useState<CheckinMode | undefined>(undefined);
  const on = (id: CapabilityId): boolean => shown[id] ?? capabilityOn(e, id);
  const truth = CAPABILITY_IDS.map((id) => capabilityOn(e, id)).join();
  useEffect(() => {
    void truth;
    setShown({});
  }, [truth]);
  const ruled = e.checkin;
  useEffect(() => {
    void ruled;
    setCheckin(undefined);
  }, [ruled]);
  const rows = capabilityStatuses(k.apps, on);
  const here = `/events/${e.id}/manage/settings` as const;
  const owner = useMemo<EventSlotOwner>(
    () => slotOwnerOf(e, "settings", eventRole(e, k.me, k.city), eventPhase(e, now), here),
    [e, k.me, k.city, now, here],
  );
  const manageOwner = useMemo(() => ({ sub: e.id, variant: "manage" as const }), [e.id]);
  const saysOwner = useMemo(() => ({ sub: e.id }), [e.id]);
  const show = (id: CapabilityId, value: boolean | undefined): void =>
    setShown((was) => {
      const next: Partial<Record<CapabilityId, boolean>> = { ...was };
      if (value === undefined) delete next[id];
      else next[id] = value;
      return next;
    });
  const flip = (id: CapabilityId, enabled: boolean): void => {
    show(id, enabled);
    if (id === "live") {
      saveRules({ live: enabled }, () => show(id, undefined));
      return;
    }
    void run(async () => {
      const out = await k.a.setCapability({ key: { city: e.polis, event: e.id }, capability: id, enabled });
      if (!out.ok) {
        show(id, undefined);
        said(k, out);
      }
    })();
  };
  return (
    <>
      <CapabilityList
        t={t}
        rows={rows}
        checkin={checkin ?? e.checkin}
        onCheckin={(mode) => {
          setCheckin(mode);
          saveRules({ checkin: mode }, () => setCheckin(undefined));
        }}
        onSwitch={flip}
        onInstall={(id) => k.go(installAddress(CAPABILITY_META[id].app, here))}
        toolbox={k.renderSlot("events.toolbox", owner)}
        unsent={(id) => !!e.capabilities[id].pending}
      />
      {k.renderSlot("events.poap", manageOwner)}
      {on("live") ? k.renderSlot("events.says", saysOwner) : null}
    </>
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
      onClick={() => k.go(`/events/new/copy/${e.id}`)}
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
