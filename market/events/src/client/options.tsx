import { Button } from "@pol/ui-kit/button";
import { Switch } from "@pol/ui-kit/switch";
import { Check, DoorOpen, Minus, Plus, Users } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import type { T } from "./kit.ts";

export interface Opts {
  readonly plan: number | null;
  readonly approve: boolean;
  readonly live?: boolean;
}

export const PLAN_START = 20;

export function Options({
  t,
  value,
  onChange,
  planHint,
}: {
  readonly t: T;
  readonly value: Opts;
  readonly onChange: (v: Opts) => void;
  readonly planHint?: string;
}): ReactNode {
  const approve = useId();
  const liveId = useId();
  return (
    <div className="ev-opts">
      <div className="ev-opt">
        <Check className="ev-opt-i" aria-hidden />
        <label className="grow" htmlFor={approve}>
          {t("需要审批")}
        </label>
        <Switch id={approve} checked={value.approve} onCheckedChange={(approve) => onChange({ ...value, approve })} />
      </div>
      <Plan t={t} value={value.plan} onChange={(plan) => onChange({ ...value, plan })} {...(planHint ? { hint: planHint } : {})} />
      <div className="ev-opt">
        <DoorOpen className="ev-opt-i" aria-hidden />
        <div className="grow ev-opt-stack">
          <label htmlFor={liveId}>{t("开启现场")}</label>
          <span className="ev-opt-sub">{t("开启后，所有人当天可进入现场互动")}</span>
        </div>
        <Switch id={liveId} checked={!!value.live} onCheckedChange={(live) => onChange({ ...value, live })} />
      </div>
    </div>
  );
}

/* 计划人数：开关在右边，开着时左边是 − 数字 ＋。框里打的字认得出才交出去；打空了离开框就回到原来的数 */
function Plan({
  t,
  value,
  onChange,
  hint,
}: {
  readonly t: T;
  readonly value: number | null;
  readonly onChange: (v: number | null) => void;
  readonly hint?: string;
}): ReactNode {
  const id = useId();
  const [text, setText] = useState(value == null ? "" : String(value));
  useEffect(() => setText(value == null ? "" : String(value)), [value]);
  const type = (s: string): void => {
    const v = s.replace(/\D/g, "").replace(/^0+/, "").slice(0, 6);
    setText(v);
    if (v) onChange(Number(v));
  };
  return (
    <div className="ev-opt">
      <Users className="ev-opt-i" aria-hidden />
      {hint ? (
        <div className="grow ev-opt-stack">
          <label htmlFor={id}>{t("计划人数")}</label>
          <span className="ev-opt-sub">{hint}</span>
        </div>
      ) : (
        <label className="grow" htmlFor={id}>
          {t("计划人数")}
        </label>
      )}
      {value == null ? (
        <span className="ev-opt-v">{t("不限", { $ctx: "计划人数：不写人数" })}</span>
      ) : (
        <span className="ev-stepper">
          <Button variant="ghost" aria-label={t("减少")} disabled={value <= 1} onClick={() => onChange(value - 1)}>
            <Minus aria-hidden />
          </Button>
          <input
            className="ev-stepper-n"
            inputMode="numeric"
            autoComplete="off"
            aria-label={t("计划人数")}
            value={text}
            onChange={(x) => type(x.target.value)}
            onBlur={() => setText(String(value))}
          />
          <Button variant="ghost" aria-label={t("增加")} onClick={() => onChange(value + 1)}>
            <Plus aria-hidden />
          </Button>
        </span>
      )}
      <Switch id={id} checked={value != null} onCheckedChange={(on) => onChange(on ? PLAN_START : null)} />
    </div>
  );
}
