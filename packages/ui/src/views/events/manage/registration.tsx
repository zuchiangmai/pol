/* 管理 · 报名（spec #350 的 B5）：只有活动选项那几行（需要审批、计划人数），填法在 options.tsx。
   改一样就签一条 ev/edit，只写改了的那几样：拨需要审批的那一下马上写；计划人数停手一会儿（WAIT）才写，连按几下 ＋ 只签一条，离开这一页时没写的先写掉。
   行上先写新的值，不等记录回来。那几行放在一张卡里（ui.tsx 的 Panel），和别的标签一样 */
import { useEffect, useRef, useState } from "react";
import { domain } from "../../../v02/lib/i18n.js";
import { Options, type Opts } from "../options.tsx";
import type { PageProps } from "../types.ts";
import { Panel } from "./ui.tsx";

const t = domain("events");

const WAIT = 800;

export function Registration({ api, e, run }: PageProps) {
  const [v, setV] = useState<Opts>({ plan: e.plan, approve: e.approve });
  /* 别处（另一位主办、另一台设备）改了：跟上 */
  useEffect(() => setV({ plan: e.plan, approve: e.approve }), [e.plan, e.approve]);
  const now = useRef({ e, run, api });
  now.current = { e, run, api };
  const pending = useRef<Opts | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flush = () => {
    clearTimeout(timer.current);
    const next = pending.current;
    pending.current = null;
    if (!next) return;
    const { e, run, api } = now.current;
    const diff = Object.fromEntries(Object.entries(next).filter(([k, x]) => x !== e[k as keyof Opts]));
    if (Object.keys(diff).length) run(() => api.edit(e, diff))();
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: as in V0.2
  useEffect(() => flush, []);
  const save = (next: Opts) => {
    const quick = next.approve !== v.approve;
    setV(next);
    pending.current = next;
    clearTimeout(timer.current);
    if (quick) flush();
    else timer.current = setTimeout(flush, WAIT);
  };
  return (
    <section className="ev-registration">
      <Panel title={t("活动选项")}>
        <Options value={v} onChange={save} />
      </Panel>
    </section>
  );
}
