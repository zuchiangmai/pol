/* 管理 · 报名（spec #350 的 B5）：只有活动选项那几行（需要审批、计划人数），填法在 options.tsx。
   改一样就签一条 ev/edit，只写改了的那几样：拨需要审批的那一下马上写；计划人数停手一会儿（WAIT）才写，连按几下 ＋ 只签一条，离开这一页时没写的先写掉。
   行上先写新的值，不等记录回来。那几行放在一张卡里（ui.tsx 的 Panel），和别的标签一样 */
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { EvFields } from "../../model.ts";
import type { PageProps } from "../event.tsx";
import { Options, type Opts } from "../options.tsx";
import { Panel } from "./ui.tsx";

const WAIT = 800;

export function Registration({ k, e, run }: PageProps): ReactNode {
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
  return (
    <section className="ev-registration">
      <Panel title={t("活动选项")}>
        <Options t={t} value={v} onChange={save} />
      </Panel>
    </section>
  );
}
