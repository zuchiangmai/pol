import { Button } from "@pol/ui-kit/button";
import { Switch } from "@pol/ui-kit/switch";
import { Minus, Plus, UserCheck, Users } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import type { T } from "./kit.ts";

export interface Opts {
  readonly plan: number | null;
  readonly approve: boolean;
}

const PLAN_START = 20;

/** The rules of signing up: whether a host approves each one, and how many are planned for. */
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
  return (
    <div className="ev-opts">
      <div className="ev-opt">
        <UserCheck className="ev-opt-i" aria-hidden />
        <label className="grow" htmlFor={approve}>
          {t("Require approval")}
        </label>
        <Switch id={approve} checked={value.approve} onCheckedChange={(approve) => onChange({ ...value, approve })} />
      </div>
      <Plan t={t} value={value.plan} onChange={(plan) => onChange({ ...value, plan })} {...(planHint ? { hint: planHint } : {})} />
    </div>
  );
}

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
          <label htmlFor={id}>{t("Planned size")}</label>
          <span className="ev-opt-sub">{hint}</span>
        </div>
      ) : (
        <label className="grow" htmlFor={id}>
          {t("Planned size")}
        </label>
      )}
      {value == null ? (
        <span className="ev-opt-v">{t("No limit", { $ctx: "Planned capacity: no number set" })}</span>
      ) : (
        <span className="ev-stepper">
          <Button variant="ghost" aria-label={t("Decrease")} disabled={value <= 1} onClick={() => onChange(value - 1)}>
            <Minus aria-hidden />
          </Button>
          <input
            className="ev-stepper-n"
            inputMode="numeric"
            autoComplete="off"
            aria-label={t("Planned size")}
            value={text}
            onChange={(x) => type(x.target.value)}
            onBlur={() => setText(String(value))}
          />
          <Button variant="ghost" aria-label={t("Increase")} onClick={() => onChange(value + 1)}>
            <Plus aria-hidden />
          </Button>
        </span>
      )}
      <Switch id={id} checked={value != null} onCheckedChange={(on) => onChange(on ? PLAN_START : null)} />
    </div>
  );
}
