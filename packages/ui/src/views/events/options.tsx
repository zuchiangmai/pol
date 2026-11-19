/* 活动选项（spec #350 的 B1、B2、B5）：新建页、编辑页、管理 · 报名都用这一份。照 Luma 的一行一样：图标、名字在左，现在的值在右，行高不随值变。
   需要审批是一个开关；计划人数也是一个开关：关着写「不限」，开着就在同一行 − N ＋（打开是 20，能直接打，只认 1 以上的整数），没有浮层。
   主办那一行谁用谁给（新建页只给城的审核人，编辑页写不能改）。
   这里只管填，不签名：每改一下都交给 onChange，谁用谁决定什么时候写 ev/edit（或建活动时写进 ev/event） */
import { Check, Minus, Plus, UserRound, Users } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { domain } from "../../v02/lib/i18n.js";
import { Button } from "../../v02/ui/button";
import { Switch } from "../../v02/ui/switch";

const t = domain("events");

export interface Opts {
  /* 1 以上的整数，null 是不限 */
  plan: number | null;
  approve: boolean;
}

/* 打开计划人数时先给的人数 */
export const PLAN_START = 20;

/* value 是现在填的；host 是主办那一行右边的东西（不给就没有这一行） */
export function Options({ value, onChange, host }: { value: Opts; onChange: (v: Opts) => void; host?: ReactNode }) {
  const approve = useId();
  return (
    <div className="ev-opts">
      <div className="ev-opt">
        <Check className="ev-opt-i" aria-hidden />
        <label className="grow" htmlFor={approve}>
          {t("需要审批")}
        </label>
        <Switch id={approve} checked={value.approve} onCheckedChange={(approve) => onChange({ ...value, approve })} />
      </div>
      <Plan value={value.plan} onChange={(plan) => onChange({ ...value, plan })} />
      {host ? (
        <div className="ev-opt">
          <UserRound className="ev-opt-i" aria-hidden />
          <span className="grow">{t("主办", { $ctx: "活动选项的一行：这一场的首位主办" })}</span>
          {host}
        </div>
      ) : null}
    </div>
  );
}

/* 计划人数：开关在右边，开着时左边是 − 数字 ＋。框里打的字认得出才交出去；打空了离开框就回到原来的数 */
function Plan({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) {
  const id = useId();
  const [text, setText] = useState(value == null ? "" : String(value));
  useEffect(() => setText(value == null ? "" : String(value)), [value]);
  const type = (s: string) => {
    const v = s.replace(/\D/g, "").replace(/^0+/, "").slice(0, 6);
    setText(v);
    if (v) onChange(Number(v));
  };
  return (
    <div className="ev-opt">
      <Users className="ev-opt-i" aria-hidden />
      <label className="grow" htmlFor={id}>
        {t("计划人数")}
      </label>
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
