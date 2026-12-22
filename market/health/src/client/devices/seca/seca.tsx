import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { ArrowDown, ArrowUp, Check, ChevronRight, History } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import type { BodyScan } from "../../db/handlers.ts";
import { TopBar } from "../../parts.tsx";
import { DEVICE_MODEL, deviceTitle } from "../device-names.ts";
import {
  bivaPoint,
  C,
  deltaOf,
  KCAL_TO_MJ,
  levelOf,
  MUSCLE_LEVELS,
  numOf,
  SEGMENTS,
  type Segment,
  SSMM,
  SSMM_BI,
  sideDigits,
  TREND_MIN,
  textOf,
  trendOf,
  trendXY,
  vatBands,
  vatLevel,
  WEIGHT_LEVELS,
  zPos,
} from "./seca-model.ts";

const t = domain("health");

const n = (v: number, digits: number) => fmt.number(v, { minimumFractionDigits: digits, maximumFractionDigits: digits });
const when = (ms: number) => fmt.dateTime(ms, { dateStyle: "medium", timeStyle: "short" });
const day = (ms: number) => fmt.date(ms);

const U = { kg: "kg", kgm2: "kg/m²", pct: "%", l: "L", ohm: "Ω", deg: "°", cm: "cm", kcal: "kcal/d", pts: "" } as const;

const segLabel = (s: Segment) =>
  s === "torso"
    ? t("Torso")
    : s === "rightArm"
      ? t("Right arm")
      : s === "leftArm"
        ? t("Left arm")
        : s === "rightLeg"
          ? t("Right leg")
          : t("Left leg");

const bccLabel = (v: string) => {
  switch (v.replace(/[\s_-]+/g, "").toLowerCase()) {
    case "average":
      return t("Average");
    case "overweight":
      return t("Overweight");
    case "underweight":
      return t("Underweight");
    case "active":
      return t("Active");
    case "athletic":
      return t("Athletic");
    case "obese":
    case "obesity":
      return t("Obese");
    case "sarcopenic":
    case "sarcopenia":
      return t("Sarcopenic");
    case "sarcopenicobesity":
      return t("Sarcopenic obesity");
    default:
      return v.replace(/([a-z])([A-Z])/g, "$1 $2");
  }
};
const levelLabel = (k: number) => [t("Low"), t("Normal"), t("High"), t("Very high")][k] ?? "";

interface Ctx {
  scans: readonly BodyScan[];
  i: number;
  sent?: boolean | null;
}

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
  const raw = deltaOf(ctx.scans, ctx.i, code);
  const d = raw === null ? null : Number((raw * scale).toFixed(digits));
  if (d === null || d === 0) return null;
  const signed = fmt.number(d, { signDisplay: "exceptZero", minimumFractionDigits: digits, maximumFractionDigits: digits });
  return (
    <span
      className="h-sec-d"
      data-dir={d > 0 ? "up" : "down"}
      role="img"
      aria-label={t("Compared with last time: {d}", { d: unit ? `${signed} ${unit}` : signed })}
    >
      {label ? <span className="h-sec-dl">{t("vs. last time")}</span> : null}
      {d > 0 ? <ArrowUp /> : <ArrowDown />}
      {n(Math.abs(d), digits)}
    </span>
  );
}

function Trend({ ctx, code }: { ctx: Ctx; code: string }) {
  const pts = trendOf(ctx.scans, ctx.i, code);
  if (pts.length < TREND_MIN) return null;
  const xy = trendXY(pts.map((p) => p.v));
  const line = xy.map((p) => `${p.x},${p.y}`).join(" ");
  const last = xy.length - 1;
  return (
    <figure className="h-sec-trend" aria-label={t("Trend over {n, number} measurements", { n: pts.length })}>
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
        <small>{t("This time")}</small>
      </figcaption>
    </figure>
  );
}

interface Main {
  code: string;
  unit: string;
  digits: number;
  scale?: number;
}

interface Sub {
  label: string;
  code: string;
  unit: string;
  digits: number;
  scale?: number;
  pct?: string;
}

function Card({
  ctx,
  title,
  abbr,
  main,
  subs = [],
  missing,
  shown,
  children,
}: {
  ctx: Ctx;
  title: string;
  abbr: string;
  main?: Main;
  subs?: Sub[];
  missing?: string;
  shown?: number;
  children?: ReactNode;
}) {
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
              <b>{n(v * (main.scale ?? 1), shown ?? main.digits)}</b>
              {main.unit ? <small> {main.unit}</small> : null}
            </p>
            <Delta ctx={ctx} code={main.code} digits={main.digits} scale={main.scale ?? 1} unit={main.unit} />
          </div>
        ) : (
          <p className="h-note">{missing ?? t("No data")}</p>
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

function ZScale({ z }: { z: number | null }) {
  if (z === null) return null;
  return (
    <div className="h-sec-scale" role="img" aria-label={t("Muscle mass z-score {z}", { z: n(z, 2) })}>
      <div className="h-sec-track">
        <span className="h-sec-mark" style={{ insetInlineStart: `${zPos(z) * 100}%` }} />
      </div>
      <div className="h-sec-ends">
        <small>{t("Less muscle")}</small>
        <small>{t("More muscle")}</small>
      </div>
    </div>
  );
}

function Segments({ ctx, codes }: { ctx: Ctx; codes: Record<Segment, string> }) {
  const s = ctx.scans[ctx.i];
  const val = (seg: Segment) => {
    const v = numOf(s, codes[seg]);
    return (
      <div className="h-limb" data-seg={seg}>
        <small>{segLabel(seg)}</small>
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

function WaterBar({ tbw, ecw }: { tbw: number | null; ecw: number | null }) {
  if (tbw === null || ecw === null || tbw <= 0 || ecw < 0 || ecw > tbw) return null;
  const share = (ecw / tbw) * 100;
  return (
    <div className="h-sec-water">
      <div className="h-sec-bar" role="img" aria-label={t("Extracellular water is {p}% of total body water", { p: n(share, 1) })}>
        <span data-part="ecw" style={{ inlineSize: `${share}%` }} />
        <span data-part="icw" style={{ inlineSize: `${100 - share}%` }} />
      </div>
      <div className="h-sec-legend">
        <small data-part="ecw">
          {t("Extracellular water")} {n(ecw, 1)} L
        </small>
        <small data-part="icw">
          {t("Intracellular water")} {n(tbw - ecw, 1)} L
        </small>
      </div>
    </div>
  );
}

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

function Bcc({ ctx }: { ctx: Ctx }) {
  const s = ctx.scans[ctx.i];
  const cls = textOf(s, C.bcc);
  const w = textOf(s, C.bccWeight);
  const m = textOf(s, C.bccMuscle);
  if (!cls && !w && !m) return <p className="h-note">{t("No data")}</p>;
  const row = (label: string, levels: readonly string[], v: string | null) => {
    const k = levelOf(levels, v);
    return (
      <div className="h-bcc-row">
        <small>{label}</small>
        {k >= 0 ? (
          <ol className="h-bcc-steps">
            {levels.map((lv, j) => (
              <li key={lv} aria-current={j === k ? "true" : undefined}>
                {levelLabel(j)}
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
      {cls ? <p className="h-sec-v">{bccLabel(cls)}</p> : null}
      {row(t("Weight"), WEIGHT_LEVELS, w)}
      {row(t("Muscle"), MUSCLE_LEVELS, m)}
    </div>
  );
}

const VAT_LABELS = () => [t("Normal"), t("Increased"), t("High")];

function VatBar({ v, from, high, k, digits }: { v: number; from: number; high: number; k: number; digits: number }) {
  const end = Math.max(high * 1.5, v * 1.1);
  const pos = (x: number) => `${Math.min(100, Math.max(0, (x / end) * 100))}%`;
  const label = k >= 0 ? (VAT_LABELS()[k] ?? "") : "";
  const vals = { v: n(v, digits), level: label, from: fmt.number(from), high: fmt.number(high) };
  const aria = label
    ? t("Visceral fat {v} L, {level}. Normal up to {from} L, high from {high} L.", vals)
    : t("Visceral fat {v} L. Normal up to {from} L, high from {high} L.", vals);
  return (
    <div className="h-vat" role="img" aria-label={aria}>
      {label ? (
        <p className="h-vat-lv" data-level={k}>
          {label}
        </p>
      ) : null}
      <div className="h-vat-track" aria-hidden="true">
        <span data-band="0" style={{ inlineSize: pos(from) }} />
        <span data-band="1" style={{ inlineSize: `calc(${pos(high)} - ${pos(from)})` }} />
        <span data-band="2" />
        <span className="h-sec-mark" style={{ insetInlineStart: pos(v) }} />
      </div>
      <div className="h-vat-ticks" aria-hidden="true">
        <small style={{ insetInlineStart: pos(from) }}>{fmt.number(from)}</small>
        <small style={{ insetInlineStart: pos(high) }}>{fmt.number(high)}</small>
      </div>
    </div>
  );
}

function VatCard({ ctx }: { ctx: Ctx }) {
  const s = ctx.scans[ctx.i];
  const v = numOf(s, C.vat);
  const b = vatBands(s);
  const wc = numOf(s, C.wc);
  const digits = v !== null && b ? sideDigits(v, [b.from, b.high]) : 1;
  const missing =
    ctx.sent === true
      ? t("Visceral fat couldn’t be worked out this time.")
      : ctx.sent === false
        ? `${t("Can’t be calculated without waist circumference.")} ${t("Enter your waist next time you measure to get it.")}`
        : t("Can’t be calculated without waist circumference.");
  return (
    <Card
      ctx={ctx}
      title={t("Visceral adipose tissue")}
      abbr="VAT"
      main={{ code: C.vat, unit: U.l, digits: 1 }}
      shown={digits}
      missing={missing}
    >
      {v !== null && b ? <VatBar v={v} from={b.from} high={b.high} k={vatLevel(s, v, b)} digits={digits} /> : null}
      {wc !== null ? <p className="h-note">{t("Waist this time: {n, number} cm", { n: Math.round(wc * 100) })}</p> : null}
    </Card>
  );
}

function Report({ ctx }: { ctx: Ctx }) {
  const s = ctx.scans[ctx.i];
  const ree = numOf(s, C.ree);
  return (
    <div className="h-secs">
      <Card
        ctx={ctx}
        title={t("Fat mass index")}
        abbr="FMI"
        main={{ code: C.fmi, unit: U.kgm2, digits: 1 }}
        subs={[
          { label: t("Fat mass"), code: C.fm, unit: U.kg, digits: 2 },
          { label: t("Body fat percentage"), code: C.fmp, unit: U.pct, digits: 1 },
        ]}
      />
      <Card
        ctx={ctx}
        title={t("Fat-free mass index")}
        abbr="FFMI"
        main={{ code: C.ffmi, unit: U.kgm2, digits: 1 }}
        subs={[{ label: t("Fat-free mass"), code: C.ffm, unit: U.kg, digits: 2, pct: C.ffmp }]}
      />
      <Card
        ctx={ctx}
        title={t("Body fat percentage")}
        abbr="FM %"
        main={{ code: C.fmp, unit: U.pct, digits: 1 }}
        subs={[
          { label: t("Fat mass"), code: C.fm, unit: U.kg, digits: 2 },
          { label: t("Fat mass index"), code: C.fmi, unit: U.kgm2, digits: 1 },
        ]}
      />
      <Card
        ctx={ctx}
        title={t("Skeletal muscle mass")}
        abbr="SMM"
        main={{ code: C.smm, unit: U.kg, digits: 2 }}
        subs={[
          { label: t("Skeletal muscle share of weight"), code: C.smmp, unit: U.pct, digits: 1 },
          { label: t("Body mass index"), code: C.bmi, unit: U.kgm2, digits: 1 },
        ]}
      >
        <ZScale z={numOf(s, C.zsmi)} />
      </Card>
      <Card
        ctx={ctx}
        title={t("Skeletal muscle index (MRI)")}
        abbr="SMI"
        main={{ code: C.smi, unit: U.kgm2, digits: 1 }}
        subs={[{ label: t("Skeletal muscle mass"), code: C.smm, unit: U.kg, digits: 2 }]}
      />
      <Card ctx={ctx} title={t("Skeletal muscle mass over age")} abbr="SMM" main={{ code: C.smoa, unit: U.kg, digits: 2 }} />
      <Card ctx={ctx} title={t("Phase angle")} abbr="PhA" main={{ code: C.pha, unit: U.deg, digits: 1 }} />
      <Card
        ctx={ctx}
        title={t("Water ratio")}
        abbr="ECW / TBW"
        main={{ code: C.wr, unit: U.pct, digits: 1 }}
        subs={[
          { label: t("Total body water"), code: C.tbw, unit: U.l, digits: 1, pct: C.tbwp },
          { label: t("Extracellular water"), code: C.ecw, unit: U.l, digits: 1, pct: C.ecwp },
        ]}
      />
      <VatCard ctx={ctx} />
      <Card
        ctx={ctx}
        title={t("Appendicular skeletal muscle index (DXA)")}
        abbr="ASMI"
        main={{ code: C.asmi, unit: U.kgm2, digits: 1 }}
        subs={[{ label: t("Appendicular skeletal muscle mass"), code: C.asmm, unit: U.kg, digits: 2, pct: C.asmp }]}
      />
      <Card ctx={ctx} title={t("Waist circumference")} abbr="WC" main={{ code: C.wc, unit: U.cm, digits: 1, scale: 100 }} />
      <Card ctx={ctx} title={t("Body composition chart")} abbr="BCC">
        <Bcc ctx={ctx} />
      </Card>
      <Card
        ctx={ctx}
        title={t("Segmental skeletal muscle mass")}
        abbr="SSMM"
        subs={[{ label: t("Total skeletal muscle mass"), code: C.smm, unit: U.kg, digits: 2 }]}
      >
        <Segments ctx={ctx} codes={SSMM} />
      </Card>
      <Card
        ctx={ctx}
        title={t("Body water")}
        abbr="TBW / ECW"
        subs={[
          { label: t("Total body water"), code: C.tbw, unit: U.l, digits: 1, pct: C.tbwp },
          { label: t("Extracellular water"), code: C.ecw, unit: U.l, digits: 1, pct: C.ecwp },
        ]}
      >
        <WaterBar tbw={numOf(s, C.tbw)} ecw={numOf(s, C.ecw)} />
      </Card>
      <Card
        ctx={ctx}
        title={t("Skeletal muscle mass over age (BMI-independent)")}
        abbr="SMM"
        main={{ code: C.smoaBi, unit: U.kg, digits: 2 }}
      />
      <Card ctx={ctx} title={t("Segmental skeletal muscle mass (BMI-independent)")} abbr="SSMM">
        <Segments ctx={ctx} codes={SSMM_BI} />
      </Card>
      <Card
        ctx={ctx}
        title={t("Bioelectrical impedance vector analysis")}
        abbr="BIVA"
        subs={[
          { label: t("Resistance"), code: C.r, unit: U.ohm, digits: 1 },
          { label: t("Reactance"), code: C.xc, unit: U.ohm, digits: 1 },
        ]}
      >
        <Biva zr={numOf(s, C.bivaR)} zxc={numOf(s, C.bivaXc)} />
      </Card>
      <Card
        ctx={ctx}
        title={t("TRU Body Score")}
        abbr="TBS"
        main={{ code: C.tbs, unit: t("points"), digits: 0 }}
        subs={[
          { label: t("Muscle score"), code: C.tbsMuscle, unit: t("points"), digits: 0 },
          { label: t("Fat score"), code: C.tbsFat, unit: t("points"), digits: 0 },
        ]}
      />
      <Card
        ctx={ctx}
        title={t("Resting energy expenditure")}
        abbr="REE"
        main={{ code: C.ree, unit: U.kcal, digits: 0 }}
        subs={[{ label: t("Total energy expenditure"), code: C.tee, unit: U.kcal, digits: 0 }]}
      >
        {ree !== null ? <p className="h-note">{t("About {mj} MJ/day", { mj: n(ree * KCAL_TO_MJ, 2) })}</p> : null}
        {numOf(s, C.tee) === null ? (
          <p className="h-note">{t("Total energy expenditure can’t be calculated without the physical activity level (PAL).")}</p>
        ) : null}
      </Card>
      <Card
        ctx={ctx}
        title={t("Body mass index")}
        abbr="BMI"
        main={{ code: C.bmi, unit: U.kgm2, digits: 1 }}
        subs={[
          { label: t("Weight"), code: C.weight, unit: U.kg, digits: 1 },
          { label: t("Height"), code: C.height, unit: U.cm, digits: 1, scale: 100 },
        ]}
      />
      <Card ctx={ctx} title={t("Weight")} abbr="Weight" main={{ code: C.weight, unit: U.kg, digits: 1 }} />
    </div>
  );
}

export function SecaReport({
  scans,
  back,
  pdfFor,
  sentFor,
}: {
  scans: readonly BodyScan[] | null;
  back: () => void;
  pdfFor?: (device: string, at: number) => Promise<string | null>;
  sentFor?: (device: string, at: number) => Promise<boolean | null>;
}) {
  const [i, setI] = useState(0);
  const [open, setOpen] = useState(false);
  const list = scans ?? [];
  const at = Math.min(i, Math.max(0, list.length - 1));
  const cur = list[at];
  const [pdf, setPdf] = useState<string | null>(null);
  const [sent, setSent] = useState<boolean | null>(null);
  useEffect(() => {
    setSent(null);
    if (!cur || !sentFor) return;
    let live = true;
    void sentFor(cur.device, cur.start_ms).then((v) => live && setSent(v));
    return () => {
      live = false;
    };
  }, [cur, sentFor]);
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
        title={deviceTitle("seca")}
        sub={cur ? `${DEVICE_MODEL.seca} · ${when(cur.start_ms)}` : DEVICE_MODEL.seca}
        back="page"
        onBack={back}
        right={
          list.length ? (
            <Button variant={open ? "secondary" : "ghost"} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
              <History /> {t("History")}
            </Button>
          ) : null
        }
      />
      {scans === null ? <p className="h-note">{t("Opening…")}</p> : null}
      {scans && !list.length ? (
        <div className="h-notice">
          <p className="h-notice-t">{t("No body composition data yet")}</p>
          <p className="h-note">{t("Results appear here after a SECA mBCA Pro measurement in the testing room.")}</p>
        </div>
      ) : null}
      {open && list.length ? (
        <section className="h-sec-hist" aria-label={t("Measurements")}>
          <p className="h-note">{t("{n, plural, one {# measurement} other {# measurements}}", { n: list.length })}</p>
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
                  {k === 0 ? <span className="h-tag">{t("Latest")}</span> : null}
                  {k === at ? <Check /> : null}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {cur && at > 0 ? (
        <div className="h-banner" data-tone="info" role="status">
          <span className="h-banner-t">{t("Viewing the measurement from {date}", { date: when(cur.start_ms) })}</span>
          <Button variant="ghost" onClick={() => setI(0)}>
            {t("Back to Latest")}
          </Button>
        </div>
      ) : null}
      {pdf ? (
        <a className="h-sec-pdf" href={pdf} target="_blank" rel="noopener noreferrer">
          {t("PDF report")}
        </a>
      ) : null}
      {cur ? <Report ctx={{ scans: list, i: at, sent }} /> : null}
      {cur ? <p className="h-note">{t("For reference ranges and ratings, see the report from the testing room.")}</p> : null}
    </div>
  );
}

export function SecaReportRow({ scan, go }: { scan: BodyScan; go: (path: string) => void }) {
  const v = (code: string, unit: string, digits: number) => {
    const x = numOf(scan, code);
    return x === null ? "–" : `${n(x, digits)} ${unit}`;
  };
  return (
    <button type="button" className="h-report" onClick={() => go("health/seca")}>
      <span className="h-report-t">
        <b>{deviceTitle("seca")}</b>
        <small>{fmt.date(scan.start_ms, "short")}</small>
      </span>
      <span className="h-report-v">
        <span>
          <small>{t("Body fat percentage")}</small>
          <b>{v(C.fmp, U.pct, 1)}</b>
        </span>
        <span>
          <small>{t("Skeletal muscle mass")}</small>
          <b>{v(C.smm, U.kg, 1)}</b>
        </span>
      </span>
      <ChevronRight aria-hidden="true" className="h-report-go" />
    </button>
  );
}
