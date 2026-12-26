import { domain, fmt, lang as locale } from "@pol/locale/words";
import { digits, type Shown } from "./model.ts";
import { resultText } from "./names.ts";

const t = domain("health");

export const unitText = (u: string): string => (u === "/min" ? t("/min") : u);

export function Duration({ ms }: { ms: number }) {
  const total = Math.round(ms / 60_000);
  const h = Math.floor(total / 60);
  const parts = (n: number, unit: "hour" | "minute") =>
    new Intl.NumberFormat(locale(), { style: "unit", unit, unitDisplay: "short" }).formatToParts(n).map((p, i) =>
      p.type === "unit" || p.type === "literal" ? (
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one number, always in the same order
        <small key={i}>{p.value}</small>
      ) : (
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one number, always in the same order
        <span key={i}>{p.value}</span>
      ),
    );
  return (
    <>
      {h ? (
        <>
          <span className="h-dur">{parts(h, "hour")}</span>{" "}
        </>
      ) : null}
      <span className="h-dur">{parts(total % 60, "minute")}</span>
    </>
  );
}

export function Value({ s, lab = false }: { s: Shown; lab?: boolean }) {
  switch (s.kind) {
    case "num":
      return (
        <>
          {s.cmp ? `${s.cmp === "<=" ? "≤" : s.cmp === ">=" ? "≥" : s.cmp} ` : ""}
          {fmt.number(s.value, digits(s.value, lab || s.unit === "cm"))}
          {s.unit ? <small> {unitText(s.unit)}</small> : null}
        </>
      );
    case "duration":
      return <Duration ms={s.ms} />;
    case "text":
      return <span className="h-val-tx">{resultText(s.text)}</span>;
    default:
      return <>–</>;
  }
}
