/* 单位的比较写法（化验单上印的单位和指标可选的 UCUM 单位对不对得上）。
   这个文件不 import 别的东西：数据库 worker 也要用它，不能把向量模型的分词器带进去。 */

/** 中文写法的单位 → 比较用的写法（用 \u 转义写，界面文字检查只认字面的中文） */
const ALIASES: Record<string, string> = {
  "\u6b21/\u5206": "/min",
  "\u6b21/min": "/min",
  "\u6b21/\u5206\u949f": "/min",
  "\u6beb\u7c73\u6c5e\u67f1": "mmhg",
};

/** 单位的比较写法：不分大小写和空格，^ 当 *，µ μ 当 u，去掉方括号和开头的 x ×；数值上等价的几组写成一样 */
export function unitKey(u: string): string {
  const k = u
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[µμ]/g, "u")
    .replace(/\^/g, "*")
    .replace(/[[\]{}_]/g, "")
    .replace(/^[x×*]/, "")
    /* OCR 把 IU 的 I 认成 l：「mlU/mL」 */
    .replace(/(^|[mku])lu(?=\/)/, "$1iu");
  const same: Record<string, string> = {
    ...ALIASES,
    "10*9/l": "10*3/ul",
    "10*12/l": "10*6/ul",
    "10*3/mm3": "10*3/ul",
    "/nl": "10*3/ul",
    "/pl": "10*6/ul",
    "g/100ml": "g/dl",
    /* 印的「Cells/uL」「/cumm」是每微升的个数（不是千个）：比较写法是 /ul，指标可选单位里的 /uL 带着换算 */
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
  /* 比值没有单位，印的（常是印错的 mg/dL）不算数，不换算（用户 2026-11-17 同意） */
  if (units.length === 1 && units[0] === "{ratio}") return "{ratio}";
  return units.find((u) => u === p) ?? units.find((u) => sameUnit(p, u)) ?? null;
}
