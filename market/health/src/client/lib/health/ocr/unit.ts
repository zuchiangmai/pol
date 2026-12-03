const ALIASES: Record<string, string> = {
  "\u6b21/\u5206": "/min",
  "\u6b21/min": "/min",
  "\u6b21/\u5206\u949f": "/min",
  "\u6beb\u7c73\u6c5e\u67f1": "mmhg",
};

function unitKey(u: string): string {
  const k = u
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[µμ]/g, "u")
    .replace(/\^/g, "*")
    .replace(/[[\]{}_]/g, "")
    .replace(/arb'u/g, "u")
    .replace(/^[x×*]/, "")
    .replace(/(^|[mku])lu(?=\/)/, "$1iu");
  const same: Record<string, string> = {
    ...ALIASES,
    "10*9/l": "10*3/ul",
    "10*12/l": "10*6/ul",
    "10*3/mm3": "10*3/ul",
    "/nl": "10*3/ul",
    "/pl": "10*6/ul",
    "g/100ml": "g/dl",
    "cells/ul": "/ul",
    "cell/ul": "/ul",
    "/mm3": "/ul",
    "/cumm": "/ul",
    "cells/mm3": "/ul",
    "cell/mm3": "/ul",
    "cells/cumm": "/ul",
    "cell/cumm": "/ul",
    "mmol/l": "mmol/l",
  };
  return same[k] ?? k;
}
export const sameUnit = (a: string, b: string): boolean => unitKey(a) === unitKey(b);
export const unitFits = (printed: string, units: readonly string[]): boolean => !printed.trim() || units.some((u) => sameUnit(printed, u));

/** 预选的单位：印的单位和可选的对得上就用它；没印单位时只有一个可选的才用它。
   只有一个可选单位但印的对不上（WBC 印 /µL，指标是 10*3/uL）就留空让用户点选：不换算直接存会差 1000 倍（数据流分析 2026-11-16） */
export function pickUnit(units: readonly string[], printed: string | undefined): string | null {
  const p = (printed ?? "").trim();
  if (!p) return units.length === 1 ? (units[0] ?? null) : null;
  if (units.length === 1 && units[0] === "{ratio}") return "{ratio}";
  return units.find((u) => u === p) ?? units.find((u) => sameUnit(p, u)) ?? null;
}
