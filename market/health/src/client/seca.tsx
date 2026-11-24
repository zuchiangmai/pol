/* seca mBCA Pro 身体成分报告：仿 seca 网页 Measurement 的 Single 视图，21 张图同一顺序。
   默认看最新一次；右上角「历史」列出全部测量，点一次看那一次。每张卡在数值旁边写和上一次比的变化（箭头和差值，不分好坏），
   测满 3 次才在卡片底部画走势（每次一个点，本次实心，下面写起止日期）：两次只是一段直线，看着像画坏了的分隔线。
   只有数值：seca 网页上的参考区间、评级、年龄百分位不在导出的数据里，这里不画。 */

import { fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { ArrowDown, ArrowUp, Check, ChevronRight, History } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import type { BodyScan } from "./db/handlers.ts";
import type { T } from "./face.ts";
import { TopBar } from "./parts.tsx";
import {
  bivaPoint,
  C,
  deltaOf,
  KCAL_TO_MJ,
  levelOf,
  MUSCLE_LEVELS,
  numOf,
  type Segment,
  SSMM,
  SSMM_BI,
  TREND_MIN,
  textOf,
  trendOf,
  trendXY,
  WEIGHT_LEVELS,
  zPos,
} from "./seca-model.ts";

const n = (v: number, digits: number) => fmt.number(v, { minimumFractionDigits: digits, maximumFractionDigits: digits });
const when = (ms: number) => fmt.dateTime(ms, { dateStyle: "medium", timeStyle: "short" });
const day = (ms: number) => fmt.date(ms);

const U = { kg: "kg", kgm2: "kg/m²", pct: "%", l: "L", ohm: "Ω", deg: "°", cm: "cm", kcal: "kcal/d", pts: "" } as const;

const segLabel = (t: T, s: Segment) =>
  s === "torso" ? t("躯干") : s === "rightArm" ? t("右臂") : s === "leftArm" ? t("左臂") : s === "rightLeg" ? t("右腿") : t("左腿");

/** seca 给的分型名（Average、SarcopenicObesity 这类）：先去掉空格、下划线，大小写不论 */
const bccLabel = (t: T, v: string) => {
  switch (v.replace(/[\s_-]+/g, "").toLowerCase()) {
    case "average":
      return t("一般");
    case "overweight":
      return t("超重");
    case "underweight":
      return t("偏瘦");
    case "active":
      return t("活跃型");
    case "athletic":
      return t("运动型");
    case "obese":
    case "obesity":
      return t("肥胖");
    case "sarcopenic":
    case "sarcopenia":
      return t("肌少型");
    case "sarcopenicobesity":
      return t("肌少型肥胖");
    default:
      /* 没见过的分型：把驼峰拆开，至少能读 */
      return v.replace(/([a-z])([A-Z])/g, "$1 $2");
  }
};
const levelLabel = (t: T, k: number) => [t("偏低"), t("正常"), t("偏高"), t("很高")][k] ?? "";

interface Ctx {
  scans: readonly BodyScan[];
  i: number;
  t: T;
}

/** 和上一次比：箭头加差值的绝对值，不涂好坏的颜色（体脂降是好事，肌肉降不是）。label 为假时只有箭头和数（人形图里的五段） */
function Delta({
  ctx,
  code,
  digits,
  scale = 1,
  unit,
  label = true,
}: {
  ctx: Ctx;
  code: string;
  digits: number;
  scale?: number;
  unit?: string;
  label?: boolean;
}) {
  const { t } = ctx;
  const raw = deltaOf(ctx.scans, ctx.i, code);
  /* 按显示的位数四舍五入后是 0 的不显示（没变就不写「0.0」） */
  const d = raw === null ? null : Number((raw * scale).toFixed(digits));
  if (d === null || d === 0) return null;
  const signed = fmt.number(d, { signDisplay: "exceptZero", minimumFractionDigits: digits, maximumFractionDigits: digits });
  return (
    <span
      className="h-sec-d"
      data-dir={d > 0 ? "up" : "down"}
      role="img"
      aria-label={t("与上次相比 {d}", { d: unit ? `${signed} ${unit}` : signed })}
    >
      {label ? <span className="h-sec-dl">{t("较上次")}</span> : null}
      {d > 0 ? <ArrowUp /> : <ArrowDown />}
      {n(Math.abs(d), digits)}
    </span>
  );
}

/** 走势：测满 TREND_MIN 次才画。线和底色用 SVG 拉伸铺满，点用 HTML 放，拉伸了也是圆的 */
function Trend({ ctx, code }: { ctx: Ctx; code: string }) {
  const { t } = ctx;
  const pts = trendOf(ctx.scans, ctx.i, code);
  if (pts.length < TREND_MIN) return null;
  const xy = trendXY(pts.map((p) => p.v));
  const line = xy.map((p) => `${p.x},${p.y}`).join(" ");
  const last = xy.length - 1;
  return (
    <figure className="h-sec-trend" aria-label={t("{n, number} 次测量的走势", { n: pts.length })}>
      <div className="h-sec-plot">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <polygon points={`${(xy[0] as { x: number }).x},100 ${line} ${(xy[last] as { x: number }).x},100`} className="h-sec-area" />
          <polyline
            points={line}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
          />
        </svg>
        {xy.map((p, k) => (
          <span
            key={(pts[k] as { at: number }).at}
            className="h-sec-dot"
            data-now={k === last ? "" : undefined}
            style={{ insetInlineStart: `${p.x}%`, insetBlockStart: `${p.y}%` }}
          />
        ))}
      </div>
      <figcaption>
        <small>{day((pts[0] as { at: number }).at)}</small>
        <small>{t("本次")}</small>
      </figcaption>
    </figure>
  );
}

interface Main {
  code: string;
  unit: string;
  digits: number;
  /** 库里是规范单位，显示时乘上（身高、腰围：米 → 厘米） */
  scale?: number;
}

interface Sub {
  label: string;
  code: string;
  unit: string;
  digits: number;
  scale?: number;
  /** 括号里再带一个百分比 */
  pct?: string;
}

function Card({
  ctx,
  title,
  abbr,
  main,
  subs = [],
  missing,
  children,
}: {
  ctx: Ctx;
  title: string;
  abbr: string;
  main?: Main;
  subs?: Sub[];
  missing?: string;
  children?: ReactNode;
}) {
  const { t } = ctx;
  const s = ctx.scans[ctx.i];
  const v = main ? numOf(s, main.code) : null;
  return (
    <section className="h-sec" aria-label={title}>
      <header className="h-sec-h">
        <h2>{title}</h2>
        <span className="h-sec-ab">{abbr}</span>
      </header>
      {main ? (
        v !== null ? (
          <div className="h-sec-vrow">
            <p className="h-sec-v">
              <b>{n(v * (main.scale ?? 1), main.digits)}</b>
              {main.unit ? <small> {main.unit}</small> : null}
            </p>
            <Delta ctx={ctx} code={main.code} digits={main.digits} scale={main.scale ?? 1} unit={main.unit} />
          </div>
        ) : (
          <p className="h-note">{missing ?? t("无数据")}</p>
        )
      ) : null}
      {children}
      {subs.length ? (
        <dl className="h-sec-sub">
          {subs.map((x) => {
            const sv = numOf(s, x.code);
            const pv = x.pct ? numOf(s, x.pct) : null;
            return (
              <div key={x.code}>
                <dt>{x.label}</dt>
                <dd>
                  {sv === null ? "–" : `${n(sv * (x.scale ?? 1), x.digits)}${x.unit ? ` ${x.unit}` : ""}`}
                  {pv !== null ? ` (${n(pv, 1)} %)` : ""}
                </dd>
              </div>
            );
          })}
        </dl>
      ) : null}
      {main && v !== null ? <Trend ctx={ctx} code={main.code} /> : null}
    </section>
  );
}

/** 肌肉偏少 ←→ 偏多：z 分数在 ±3 的标尺上 */
function ZScale({ z, t }: { z: number | null; t: T }) {
  if (z === null) return null;
  return (
    <div className="h-sec-scale" role="img" aria-label={t("肌肉量的 z 分数 {z}", { z: n(z, 2) })}>
      <div className="h-sec-track">
        <span className="h-sec-mark" style={{ insetInlineStart: `${zPos(z) * 100}%` }} />
      </div>
      <div className="h-sec-ends">
        <small>{t("肌肉偏少")}</small>
        <small>{t("肌肉偏多")}</small>
      </div>
    </div>
  );
}

/** 分段骨骼肌：人形居中，五段的值放在对应位置（右侧肢体在左边，和面对面看人一样） */
function Segments({ ctx, codes }: { ctx: Ctx; codes: Record<Segment, string> }) {
  const { t } = ctx;
  const s = ctx.scans[ctx.i];
  const val = (seg: Segment) => {
    const v = numOf(s, codes[seg]);
    return (
      <div className="h-limb" data-seg={seg}>
        <small>{segLabel(t, seg)}</small>
        <b>
          {v === null ? "–" : n(v, 2)}
          {v === null ? null : <small> kg</small>}
        </b>
        <Delta ctx={ctx} code={codes[seg]} digits={2} unit="kg" label={false} />
      </div>
    );
  };
  return (
    <div className="h-segs">
      {val("rightArm")}
      <svg className="h-seg-fig" viewBox="0 0 120 200" aria-hidden="true">
        <circle cx="60" cy="18" r="13" />
        <rect x="38" y="36" width="44" height="74" rx="10" data-seg="torso" />
        <rect x="18" y="38" width="16" height="72" rx="8" data-seg="rightArm" />
        <rect x="86" y="38" width="16" height="72" rx="8" data-seg="leftArm" />
        <rect x="40" y="114" width="18" height="82" rx="9" data-seg="rightLeg" />
        <rect x="62" y="114" width="18" height="82" rx="9" data-seg="leftLeg" />
      </svg>
      {val("leftArm")}
      {val("rightLeg")}
      {val("torso")}
      {val("leftLeg")}
    </div>
  );
}

/** 身体水分：总体水拆成细胞外水和其余（细胞内水） */
function WaterBar({ tbw, ecw, t }: { tbw: number | null; ecw: number | null; t: T }) {
  if (tbw === null || ecw === null || tbw <= 0 || ecw < 0 || ecw > tbw) return null;
  const share = (ecw / tbw) * 100;
  return (
    <div className="h-sec-water">
      <div className="h-sec-bar" role="img" aria-label={t("细胞外水占总体水 {p} %", { p: n(share, 1) })}>
        <span data-part="ecw" style={{ inlineSize: `${share}%` }} />
        <span data-part="icw" style={{ inlineSize: `${100 - share}%` }} />
      </div>
      <div className="h-sec-legend">
        <small data-part="ecw">
          {t("细胞外水")} {n(ecw, 1)} L
        </small>
        <small data-part="icw">
          {t("细胞内水")} {n(tbw - ecw, 1)} L
        </small>
      </div>
    </div>
  );
}

/** BIVA：Z(R/H) 横轴、Z(Xc/H) 纵轴，±4，网格在 ±2 */
function Biva({ zr, zxc }: { zr: number | null; zxc: number | null }) {
  if (zr === null || zxc === null) return null;
  const S = 160;
  const p = bivaPoint(zr, zxc, S);
  const g = (z: number) => ((z + 4) / 8) * S;
  return (
    <svg className="h-sec-biva" viewBox={`-24 -8 ${S + 32} ${S + 30}`} role="img" aria-label={`Z(R/H) ${n(zr, 2)}, Z(Xc/H) ${n(zxc, 2)}`}>
      <rect x="0" y="0" width={S} height={S} className="h-biva-bg" />
      {[-2, 2].map((z) => (
        <g key={z} className="h-biva-grid">
          <line x1={g(z)} y1="0" x2={g(z)} y2={S} />
          <line x1="0" y1={S - g(z)} x2={S} y2={S - g(z)} />
        </g>
      ))}
      <line className="h-biva-axis" x1={S / 2} y1="0" x2={S / 2} y2={S} />
      <line className="h-biva-axis" x1="0" y1={S / 2} x2={S} y2={S / 2} />
      <circle cx={p.x} cy={p.y} r="5" className="h-biva-pt" />
      <text x={S / 2} y={S + 18} textAnchor="middle">
        Z(R/H)
      </text>
      <text x="-14" y={S / 2} textAnchor="middle" transform={`rotate(-90 -14 ${S / 2})`}>
        Z(Xc/H)
      </text>
    </svg>
  );
}

/** BCC：分型名，加体重、肌肉两条四档 */
function Bcc({ ctx }: { ctx: Ctx }) {
  const { t } = ctx;
  const s = ctx.scans[ctx.i];
  const cls = textOf(s, C.bcc);
  const w = textOf(s, C.bccWeight);
  const m = textOf(s, C.bccMuscle);
  if (!cls && !w && !m) return <p className="h-note">{t("无数据")}</p>;
  const row = (label: string, levels: readonly string[], v: string | null) => {
    const k = levelOf(levels, v);
    return (
      <div className="h-bcc-row">
        <small>{label}</small>
        {k >= 0 ? (
          <ol className="h-bcc-steps">
            {levels.map((lv, j) => (
              <li key={lv} aria-current={j === k ? "true" : undefined}>
                {levelLabel(t, j)}
              </li>
            ))}
          </ol>
        ) : (
          <b>{v ?? "–"}</b>
        )}
      </div>
    );
  };
  return (
    <div className="h-bcc">
      {cls ? <p className="h-sec-v">{bccLabel(t, cls)}</p> : null}
      {row(t("体重"), WEIGHT_LEVELS, w)}
      {row(t("肌肉"), MUSCLE_LEVELS, m)}
    </div>
  );
}

function Report({ ctx }: { ctx: Ctx }) {
  const { t } = ctx;
  const s = ctx.scans[ctx.i];
  const ree = numOf(s, C.ree);
  return (
    <div className="h-secs">
      <Card
        ctx={ctx}
        title={t("脂肪质量指数")}
        abbr="FMI"
        main={{ code: C.fmi, unit: U.kgm2, digits: 1 }}
        subs={[
          { label: t("脂肪质量"), code: C.fm, unit: U.kg, digits: 2 },
          { label: t("体脂率"), code: C.fmp, unit: U.pct, digits: 1 },
        ]}
      />
      <Card
        ctx={ctx}
        title={t("去脂质量指数")}
        abbr="FFMI"
        main={{ code: C.ffmi, unit: U.kgm2, digits: 1 }}
        subs={[{ label: t("去脂质量"), code: C.ffm, unit: U.kg, digits: 2, pct: C.ffmp }]}
      />
      <Card
        ctx={ctx}
        title={t("体脂率")}
        abbr="FM %"
        main={{ code: C.fmp, unit: U.pct, digits: 1 }}
        subs={[
          { label: t("脂肪质量"), code: C.fm, unit: U.kg, digits: 2 },
          { label: t("脂肪质量指数"), code: C.fmi, unit: U.kgm2, digits: 1 },
        ]}
      />
      <Card
        ctx={ctx}
        title={t("骨骼肌量")}
        abbr="SMM"
        main={{ code: C.smm, unit: U.kg, digits: 2 }}
        subs={[
          { label: t("骨骼肌占体重"), code: C.smmp, unit: U.pct, digits: 1 },
          { label: t("体重指数"), code: C.bmi, unit: U.kgm2, digits: 1 },
        ]}
      >
        <ZScale z={numOf(s, C.zsmi)} t={t} />
      </Card>
      <Card
        ctx={ctx}
        title={t("骨骼肌指数（MRI）")}
        abbr="SMI"
        main={{ code: C.smi, unit: U.kgm2, digits: 1 }}
        subs={[{ label: t("骨骼肌量"), code: C.smm, unit: U.kg, digits: 2 }]}
      />
      <Card ctx={ctx} title={t("骨骼肌量随年龄")} abbr="SMM" main={{ code: C.smoa, unit: U.kg, digits: 2 }} />
      <Card ctx={ctx} title={t("相位角")} abbr="PhA" main={{ code: C.pha, unit: U.deg, digits: 1 }} />
      <Card
        ctx={ctx}
        title={t("水分比例")}
        abbr="ECW / TBW"
        main={{ code: C.wr, unit: U.pct, digits: 1 }}
        subs={[
          { label: t("总体水"), code: C.tbw, unit: U.l, digits: 1, pct: C.tbwp },
          { label: t("细胞外水"), code: C.ecw, unit: U.l, digits: 1, pct: C.ecwp },
        ]}
      />
      <Card ctx={ctx} title={t("内脏脂肪")} abbr="VAT" main={{ code: C.vat, unit: U.l, digits: 1 }} missing={t("缺少腰围数据，无法计算")} />
      <Card
        ctx={ctx}
        title={t("四肢骨骼肌指数（DXA）")}
        abbr="ASMI"
        main={{ code: C.asmi, unit: U.kgm2, digits: 1 }}
        subs={[{ label: t("四肢骨骼肌量"), code: C.asmm, unit: U.kg, digits: 2, pct: C.asmp }]}
      />
      <Card ctx={ctx} title={t("腰围")} abbr="WC" main={{ code: C.wc, unit: U.cm, digits: 1, scale: 100 }} />
      <Card ctx={ctx} title={t("身体成分图")} abbr="BCC">
        <Bcc ctx={ctx} />
      </Card>
      <Card ctx={ctx} title={t("分段骨骼肌")} abbr="SSMM" subs={[{ label: t("骨骼肌总量"), code: C.smm, unit: U.kg, digits: 2 }]}>
        <Segments ctx={ctx} codes={SSMM} />
      </Card>
      <Card
        ctx={ctx}
        title={t("身体水分")}
        abbr="TBW / ECW"
        subs={[
          { label: t("总体水"), code: C.tbw, unit: U.l, digits: 1, pct: C.tbwp },
          { label: t("细胞外水"), code: C.ecw, unit: U.l, digits: 1, pct: C.ecwp },
        ]}
      >
        <WaterBar tbw={numOf(s, C.tbw)} ecw={numOf(s, C.ecw)} t={t} />
      </Card>
      <Card ctx={ctx} title={t("骨骼肌量随年龄（不依赖 BMI）")} abbr="SMM" main={{ code: C.smoaBi, unit: U.kg, digits: 2 }} />
      <Card ctx={ctx} title={t("分段骨骼肌（不依赖 BMI）")} abbr="SSMM">
        <Segments ctx={ctx} codes={SSMM_BI} />
      </Card>
      <Card
        ctx={ctx}
        title={t("生物电阻抗矢量分析")}
        abbr="BIVA"
        subs={[
          { label: t("电阻"), code: C.r, unit: U.ohm, digits: 1 },
          { label: t("电抗"), code: C.xc, unit: U.ohm, digits: 1 },
        ]}
      >
        <Biva zr={numOf(s, C.bivaR)} zxc={numOf(s, C.bivaXc)} />
      </Card>
      <Card
        ctx={ctx}
        title={t("TRU 身体评分")}
        abbr="TBS"
        main={{ code: C.tbs, unit: t("分"), digits: 0 }}
        subs={[
          { label: t("肌肉分"), code: C.tbsMuscle, unit: t("分"), digits: 0 },
          { label: t("脂肪分"), code: C.tbsFat, unit: t("分"), digits: 0 },
        ]}
      />
      <Card
        ctx={ctx}
        title={t("静息能量消耗")}
        abbr="REE"
        main={{ code: C.ree, unit: U.kcal, digits: 0 }}
        subs={[{ label: t("总能量消耗"), code: C.tee, unit: U.kcal, digits: 0 }]}
      >
        {ree !== null ? <p className="h-note">{t("约 {mj} MJ/天", { mj: n(ree * KCAL_TO_MJ, 2) })}</p> : null}
        {numOf(s, C.tee) === null ? <p className="h-note">{t("缺少活动水平（PAL）数据，无法计算总能量消耗")}</p> : null}
      </Card>
      <Card
        ctx={ctx}
        title={t("体重指数")}
        abbr="BMI"
        main={{ code: C.bmi, unit: U.kgm2, digits: 1 }}
        subs={[
          { label: t("体重"), code: C.weight, unit: U.kg, digits: 1 },
          { label: t("身高"), code: C.height, unit: U.cm, digits: 1, scale: 100 },
        ]}
      />
      <Card ctx={ctx} title={t("体重")} abbr="Weight" main={{ code: C.weight, unit: U.kg, digits: 1 }} />
    </div>
  );
}

export function SecaReport({
  scans,
  back,
  pdfFor,
  t,
}: {
  scans: readonly BodyScan[] | null;
  back: () => void;
  /** 这次测量的 PDF 报告地址（自助检测取到的，后端留 7 天）；没有或过期是 null */
  pdfFor?: (device: string, at: number) => Promise<string | null>;
  t: T;
}) {
  const [i, setI] = useState(0);
  const [open, setOpen] = useState(false);
  const list = scans ?? [];
  const at = Math.min(i, Math.max(0, list.length - 1));
  const cur = list[at];
  const [pdf, setPdf] = useState<string | null>(null);
  useEffect(() => {
    setPdf(null);
    if (!cur || !pdfFor) return;
    let live = true;
    void pdfFor(cur.device, cur.start_ms).then((u) => live && setPdf(u));
    return () => {
      live = false;
    };
  }, [cur, pdfFor]);
  return (
    <div className="h-page h-seca">
      <TopBar
        title={t("身体成分")}
        sub={cur ? `seca mBCA Pro · ${when(cur.start_ms)}` : undefined}
        back="page"
        onBack={back}
        right={
          list.length ? (
            <Button variant={open ? "secondary" : "ghost"} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
              <History /> {t("历史")}
            </Button>
          ) : null
        }
        t={t}
      />
      {scans === null ? <p className="h-note">{t("正在打开…")}</p> : null}
      {scans && !list.length ? (
        <div className="h-notice">
          <p className="h-notice-t">{t("暂无身体成分数据")}</p>
          <p className="h-note">{t("在检测室做过 seca mBCA Pro 测量后，结果会显示在这里")}</p>
        </div>
      ) : null}
      {open && list.length ? (
        <section className="h-sec-hist" aria-label={t("测量记录")}>
          <p className="h-note">{t("{n, number} 次测量", { n: list.length })}</p>
          <ul>
            {list.map((s, k) => (
              <li key={`${s.device}|${s.start_ms}`}>
                <Button
                  variant="ghost"
                  className="h-sec-hi"
                  aria-current={k === at ? "true" : undefined}
                  onClick={() => {
                    setI(k);
                    setOpen(false);
                  }}
                >
                  <span>{when(s.start_ms)}</span>
                  {k === 0 ? <span className="h-tag">{t("最新")}</span> : null}
                  {k === at ? <Check /> : null}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {cur && at > 0 ? (
        <div className="h-banner" data-tone="info" role="status">
          <span className="h-banner-t">{t("正在看 {date} 的测量", { date: when(cur.start_ms) })}</span>
          <Button variant="ghost" onClick={() => setI(0)}>
            {t("回到最新")}
          </Button>
        </div>
      ) : null}
      {pdf ? (
        <a className="h-sec-pdf" href={pdf} target="_blank" rel="noopener noreferrer">
          {t("PDF 报告")}
        </a>
      ) : null}
      {cur ? <Report ctx={{ scans: list, i: at, t }} /> : null}
      {cur ? <p className="h-note">{t("参考范围和评级请以检测室出具的报告为准")}</p> : null}
    </div>
  );
}

/** 首页顶上的身体成分卡：最新一次的日期和三个值，点进报告页 */
/** 首页身体组成卡里的一行：最近一次身体成分测量，点进报告。体重在卡上已经有了，这里只列体脂率、骨骼肌量 */
export function SecaReportRow({ scan, go, t }: { scan: BodyScan; go: (path: string) => void; t: T }) {
  const v = (code: string, unit: string, digits: number) => {
    const x = numOf(scan, code);
    return x === null ? "–" : `${n(x, digits)} ${unit}`;
  };
  return (
    <button type="button" className="h-report" onClick={() => go("health/seca")}>
      <span className="h-report-t">
        <b>{t("身体成分报告")}</b>
        <small>seca mBCA Pro · {fmt.date(scan.start_ms, "short")}</small>
      </span>
      <span className="h-report-v">
        <span>
          <small>{t("体脂率")}</small>
          <b>{v(C.fmp, U.pct, 1)}</b>
        </span>
        <span>
          <small>{t("骨骼肌量")}</small>
          <b>{v(C.smm, U.kg, 1)}</b>
        </span>
      </span>
      <ChevronRight aria-hidden="true" className="h-report-go" />
    </button>
  );
}
