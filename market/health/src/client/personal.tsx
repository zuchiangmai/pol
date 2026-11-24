/* 个人资料（用户 2026-11-18 定；界面照用户给的参考：「更多」里一张「个人资料」摘要卡，点「编辑」进「个人档案」，一行一项，点一行从底下弹出纸来改）。
   - 性别、出生年月存在本机（profile.ts）；种族只在 seca 自助检测页问，不放这里（用户 2026-11-18）；
   - 身高、体重不单独存：显示库里最新的一条（仪器测的、手动记的都算，新测的自然盖过旧的）；在这里改就是手动记一条新的。 */

import { fmt, lang as locale } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Sheet } from "@pol/ui-kit/sheet";
import { ChevronRight, UserRound } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import type { Deps } from "./deps.ts";
import type { T } from "./face.ts";
import { RowButton, TopBar, useSheetHost } from "./parts.tsx";
import { ageOf, type Profile } from "./profile.ts";
import type { Ethnicity } from "./seca-self-flow.ts";

const HEIGHT = "loinc:8302-2";
const WEIGHT = "loinc:29463-7";

export const ethnicityLabel = (t: T, e: Ethnicity): string =>
  ({
    Asian: t("亚洲人"),
    Caucasian: t("白种人"),
    AfroAmerican: t("非裔"),
    Hispanic: t("拉丁裔"),
    Japanese: t("日本人"),
    Other: t("其他"),
  })[e];

const sexLabel = (t: T, g: Profile["gender"]) => (g === "Male" ? t("男") : g === "Female" ? t("女") : null);
/** 「1990年7月」这样的写法，跟着界面语言 */
const birthLabel = (b: string) =>
  new Intl.DateTimeFormat(locale(), { year: "numeric", month: "long", timeZone: "UTC" }).format(
    Date.UTC(Number(b.slice(0, 4)), Number(b.slice(5, 7)) - 1, 1),
  );

interface Facts {
  p: Profile;
  /** 最新的身高（cm）、体重（kg）；没有记录是 null */
  height: number | null;
  weight: number | null;
}

/** 读个人资料和最新的身高、体重。库打不开时身高体重空着 */
function useProfileFacts(deps: Deps): [Facts | null, () => Promise<void>] {
  const [f, setF] = useState<Facts | null>(null);
  const load = useCallback(async () => {
    const p = await deps.profile.get();
    let height: number | null = null;
    let weight: number | null = null;
    try {
      const st = await deps.db.open();
      if (st.state === "ready") {
        const rows = await deps.db.rpc.latest();
        const num = (code: string) => {
          const v = rows.find((r) => r.code === code)?.value;
          return typeof v === "number" ? v : null;
        };
        const h = num(HEIGHT);
        /* 目录里身高的单位是米 */
        height = h === null ? null : Math.round(h * 1000) / 10;
        const w = num(WEIGHT);
        weight = w === null ? null : Math.round(w * 10) / 10;
      }
    } catch {
      /* 库打不开：只显示性别、出生年月 */
    }
    setF({ p, height, weight });
  }, [deps]);
  useEffect(() => {
    void load();
  }, [load]);
  return [f, load];
}

const cm = (v: number) => `${fmt.number(v, { maximumFractionDigits: 1 })} cm`;

/** 「更多」里的「个人资料」一行：右边是摘要（年龄 · 性别 · 身高），点了进「个人档案」 */
export function AboutRow({ deps, t }: { deps: Deps; t: T }) {
  const [f] = useProfileFacts(deps);
  const parts = f
    ? [
        f.p.birth ? t("{n, number} 岁", { n: ageOf(f.p.birth, deps.now()) }) : null,
        sexLabel(t, f.p.gender),
        f.height !== null ? cm(f.height) : null,
      ].filter((x): x is string => !!x)
    : [];
  return (
    <RowButton
      icon={<UserRound />}
      label={t("个人资料")}
      value={f ? (parts.length ? parts.join(" · ") : t("未填写")) : null}
      onClick={() => deps.shell.go("health/profile")}
    />
  );
}

type Field = "sex" | "birth" | "height" | "weight";

/** 「我的档案」：一行一项，点一行弹出纸来改 */
export function ProfilePage({ deps, back, changed, t }: { deps: Deps; back: () => void; changed: () => void; t: T }) {
  const [f, reload] = useProfileFacts(deps);
  const [open, setOpen] = useState<Field | null>(null);
  const [year, setYear] = useState("");
  const [month, setMonth] = useState("");
  const [num, setNum] = useState("");
  const [err, setErr] = useState<string | undefined>();
  const thisYear = new Date(deps.now()).getFullYear();
  /* 纸挂在健康这一格里：健康的样式（按钮排两列、下拉框）只在 .health 里有效 */
  const host = useSheetHost();

  const edit = (k: Field) => {
    setErr(undefined);
    setNum("");
    /* 打开出生年月：有就按存着的，没有就清空（上次选了没保存的不留着） */
    setYear(k === "birth" && f?.p.birth ? f.p.birth.slice(0, 4) : "");
    setMonth(k === "birth" && f?.p.birth ? String(Number(f.p.birth.slice(5, 7))) : "");
    setOpen(k);
  };
  const done = async () => {
    setOpen(null);
    await reload();
  };
  const saveProfile = async (patch: Profile) => {
    try {
      await deps.profile.set(patch);
      await done();
    } catch {
      setErr(t("保存失败，请检查填写的内容"));
    }
  };
  /* 身高、体重：手动记一条新的 */
  const saveMeasure = async (metric: string, unit: string, min: number, max: number) => {
    const v = Number(num);
    if (!num.trim() || !Number.isFinite(v) || v < min || v > max) return setErr(t("保存失败，请检查填写的内容"));
    const now = deps.now();
    try {
      const r = await deps.db.rpc.enterManual({
        entries: [{ metric, value: v, unit, at: { ms: now, tz_min: -new Date(now).getTimezoneOffset() } }],
      });
      /* 库拒收了：没存进去，不能当成存好了关掉（和记录页一样） */
      if (Object.keys(r.rejected).length) return setErr(t("保存失败，请检查填写的内容"));
      /* 首页的最近值也跟着更新 */
      changed();
      await done();
    } catch {
      setErr(t("保存失败，请检查填写的内容"));
    }
  };

  const unset = <span className="h-unset">{t("未设置")}</span>;
  /** 选了还没到的月份 */
  const future = (y: string, m: string) => {
    const d = new Date(deps.now());
    return Number(y) > d.getFullYear() || (Number(y) === d.getFullYear() && Number(m) > d.getMonth() + 1);
  };
  const rows: { k: Field; label: string; value: ReactNode }[] = f
    ? [
        { k: "sex", label: t("性别"), value: sexLabel(t, f.p.gender) ?? unset },
        {
          k: "birth",
          label: t("出生年月"),
          value: f.p.birth ? `${birthLabel(f.p.birth)} · ${t("{n, number} 岁", { n: ageOf(f.p.birth, deps.now()) })}` : unset,
        },
        { k: "height", label: t("身高"), value: f.height !== null ? cm(f.height) : unset },
        { k: "weight", label: t("体重"), value: f.weight !== null ? `${fmt.number(f.weight, { maximumFractionDigits: 1 })} kg` : unset },
      ]
    : [];
  const title = open === "sex" ? t("性别") : open === "birth" ? t("出生年月") : open === "height" ? t("身高") : t("体重");

  return (
    <div className="h-page">
      <TopBar title={t("个人档案")} back="page" onBack={back} t={t} />
      <h3 className="h-group-t" id="h-profile-basic">
        {t("基本信息")}
      </h3>
      <ul className="h-rows" aria-labelledby="h-profile-basic">
        {rows.map((r) => (
          <li key={r.k}>
            <button type="button" className="h-rowbtn" onClick={() => edit(r.k)}>
              <span className="h-rowbtn-l">{r.label}</span>
              <span className="h-rowbtn-v">{r.value}</span>
              <ChevronRight aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      <p className="h-note">{t("只保存在这台设备上。身高、体重取最新的一次测量，在这里修改会记一条新的")}</p>

      <Sheet
        open={open !== null}
        onOpenChange={(o) => !o && setOpen(null)}
        title={title}
        closeLabel={t("关闭")}
        container={host}
        {...(err === undefined ? {} : { error: err })}
        actions={
          open === "sex" ? null : (
            <Button
              variant="primary"
              disabled={open === "birth" ? !(year && month) : !num.trim()}
              onClick={() =>
                void (open === "birth"
                  ? future(year, month)
                    ? setErr(t("出生年月不能晚于本月"))
                    : saveProfile({ birth: `${year}-${month.padStart(2, "0")}` })
                  : open === "height"
                    ? saveMeasure(HEIGHT, "cm", 50, 260)
                    : saveMeasure(WEIGHT, "kg", 2, 400))
              }
            >
              {t("保存")}
            </Button>
          )
        }
      >
        {open === "sex" ? (
          <div className="h-sheet-opts">
            {(["Male", "Female"] as const).map((g) => (
              <Button
                key={g}
                variant={f?.p.gender === g ? "primary" : "secondary"}
                aria-pressed={f?.p.gender === g}
                onClick={() => void saveProfile({ gender: g })}
              >
                {sexLabel(t, g)}
              </Button>
            ))}
          </div>
        ) : null}
        {open === "birth" ? (
          <div className="h-birth">
            <label className="h-field">
              <span>{t("出生年份")}</span>
              <select value={year} onChange={(e) => setYear(e.target.value)}>
                <option value="">{t("请选择")}</option>
                {Array.from({ length: thisYear - 1900 + 1 }, (_, k) => thisYear - k).map((y) => (
                  <option key={y} value={String(y)}>
                    {y}
                  </option>
                ))}
              </select>
            </label>
            <label className="h-field">
              <span>{t("出生月份")}</span>
              <select value={month} onChange={(e) => setMonth(e.target.value)}>
                <option value="">{t("请选择")}</option>
                {Array.from({ length: 12 }, (_, k) => k + 1).map((m) => (
                  <option key={m} value={String(m)}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : null}
        {open === "height" ? (
          <Input label={t("身高（cm）")} inputMode="decimal" value={num} onChange={(e) => setNum(e.target.value)} />
        ) : null}
        {open === "weight" ? (
          <Input label={t("体重（kg）")} inputMode="decimal" value={num} onChange={(e) => setNum(e.target.value)} />
        ) : null}
      </Sheet>
    </div>
  );
}
