/* 把 OCR 认出的文字行排成表，读出每一项：名称、数值、比较符、单位、参考范围、高低标记、所属套组。纯函数，不碰界面文字。
   先找表头（项目 / 结果 / 参考范围 / 单位 …）：有表头就按列的位置归格，列的顺序不限（医院的表有「结果、参考范围、单位」也有「结果、单位、参考范围」）；
   一行表头里同一种栏目出现两次（左右并排的两张表，如血常规右边的「红细胞形态」）就拆成两块，各自读。
   没有表头就按内容猜：第一个数字格是结果，后面像范围的是参考范围，像单位的是单位。
   拍照的纸会歪：先按文字框估出倾角，把坐标转正再排（转正只改坐标，不动像素）。
   这一步只读出印刷的原样，不判断是哪个指标（那是 match.ts 的事），也不换算。 */
import type { Box, OcrLine } from "./types.ts";

export interface Item {
  name: string;
  /** 所属套组（上面最近的一行只有标题的文字，如「CBC - Complete Blood Count」「尿常规」） */
  panel?: string;
  /** 标本：套组名或表头上方的报告标题说是尿检的，记 urine（同名的项目在血和尿里是两个指标，给匹配用） */
  specimen?: "urine";
  /** 数字，或定性的结果（阴性、+、positive、Yellow、0-1 这类） */
  v: number | string;
  /** 比较符：「<0.5」的 < */
  cmp?: "<" | ">" | "<=" | ">=";
  /** 印刷的单位，空格去掉（「10^6/ uL」→「10^6/uL」） */
  unit: string;
  /** 参考范围的原文（只整理空格和破折号） */
  ref?: string;
  /** 结果旁印的高低标记（↑ H 高 → H；↓ L 低 → L） */
  flag?: "H" | "L";
  /** 这一行的全部文字（给用户核对） */
  text: string;
  box: Box;
}

export interface Table {
  items: Item[];
  /** 找到了表头吗（没有就是按内容猜的，不太可靠） */
  header: boolean;
}

type Kind = "name" | "result" | "ref" | "unit" | "other";
interface Col {
  kind: Kind;
  left: number;
  /** 表头文字的中心和半宽（居中排版的列按中心对） */
  mid: number;
  half: number;
}

const fold = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");

const HEADERS: [Kind, RegExp][] = [
  [
    "name",
    /^(testname|test|tests|labtest|labtests|testdescription|description|investigation|investigations|parameter|parameters|examination|name|item|items|analyte|项目|检验项目|检查项目|项目名称|检测项目|名称|中文名称|檢驗項目|檢查項目|項目|項目名稱)$/,
  ],
  ["result", /^(result|results|value|values|resultvalue|observedvalue|结果|检验结果|检测结果|测定值|结果值|結果|檢驗結果)$/],
  [
    "ref",
    /^(biologicalreference|biologicalreferenceinterval|referenceinterval|referenceintervals|referencerange|referenceranges|referencevalue|referencevalues|ref\.?range|normalrange|normalvalue|normalvalues|reference|ref|参考范围|参考值|参考区间|正常值|正常范围|参考|參考範圍|參考值|參考區間)$/,
  ],
  ["unit", /^(unit|units|单位|單位)$/],
  ["other", /^(specimen|sample|method|testmethod|methodology|remarks?|flag|备注|标本|样本|方法|检测方法|提示|状态|英文缩写|缩写)$/],
];
const kindOf = (text: string): Kind | null => {
  const f = fold(text);
  for (const [k, re] of HEADERS) if (re.test(f)) return k;
  return f === "interval" ? "ref" : null;
};

/* ---------- 倾角 ---------- */

const cy = (b: Box) => b.y + b.h / 2;
const cx = (b: Box) => b.x + b.w / 2;

/** 估出整页文字的倾角（弧度，正值是往右下斜）：试 ±6° 内的角度，转正后同一行的格子竖向挤在一起最多的那个。
    少于 6 个框不估（算不准），返回 0。 */
export function skewOf(lines: readonly OcrLine[]): number {
  if (lines.length < 6) return 0;
  const pts = lines.map((l) => ({ x: cx(l.box), y: cy(l.box), h: Math.max(4, Math.min(l.box.h, 80)) }));
  const score = (a: number) => {
    const t = Math.tan(a);
    const ys = pts.map((p) => ({ y: p.y - p.x * t, h: p.h })).sort((p, q) => p.y - q.y);
    let s = 0;
    for (let i = 0; i < ys.length; i++) {
      const p = ys[i] as { y: number; h: number };
      for (let j = i + 1; j < ys.length; j++) {
        const q = ys[j] as { y: number; h: number };
        const d = q.y - p.y;
        const tol = Math.min(p.h, q.h) * 0.25;
        if (d > tol) break;
        s += 1 - d / (tol || 1);
      }
    }
    return s;
  };
  let best = 0;
  let bestScore = score(0);
  const step = Math.PI / 720; /* 0.25° */
  for (let k = -24; k <= 24; k++) {
    if (k === 0) continue;
    const s = score(k * step);
    if (s > bestScore * 1.05 || (s > bestScore && Math.abs(k * step) < Math.abs(best))) {
      best = k * step;
      bestScore = s;
    }
  }
  return best;
}

/** 把框按倾角 a 转正：中心点绕原点转，宽不变，高减掉倾斜多出来的那截 */
export function deskew(lines: readonly OcrLine[], a: number): OcrLine[] {
  if (!a) return [...lines];
  const c = Math.cos(a);
  const s = Math.sin(a);
  return lines.map((l) => {
    const x = cx(l.box);
    const y = cy(l.box);
    const nx = x * c + y * s;
    const ny = -x * s + y * c;
    const h = Math.max(l.box.h * 0.4, l.box.h - l.box.w * Math.abs(s));
    return { ...l, box: { x: nx - l.box.w / 2, y: ny - h / 2, w: l.box.w, h } };
  });
}

/* ---------- 行 ---------- */

const overlap = (a: Box, b: { y: number; h: number }): number => {
  const top = Math.max(a.y, b.y);
  const bottom = Math.min(a.y + a.h, b.y + b.h);
  return Math.max(0, bottom - top) / Math.min(a.h, b.h);
};

interface Row {
  y: number;
  h: number;
  cells: OcrLine[];
}

/** 竖向重叠过半的放同一行，行内按从左到右排 */
export function groupRows(lines: readonly OcrLine[]): Row[] {
  const rows: Row[] = [];
  for (const l of [...lines].sort((a, b) => cy(a.box) - cy(b.box))) {
    const row = rows.find((r) => overlap(l.box, r) > 0.5);
    if (row) {
      const top = Math.min(row.y, l.box.y);
      row.h = Math.max(row.y + row.h, l.box.y + l.box.h) - top;
      row.y = top;
      row.cells.push(l);
    } else rows.push({ y: l.box.y, h: l.box.h, cells: [l] });
  }
  for (const r of rows) r.cells.sort((a, b) => a.box.x - b.box.x);
  return rows.sort((a, b) => a.y - b.y);
}

/* ---------- 格子里的字 ---------- */

/** 数字里 OCR 常把 0 认成 O */
const digits = (s: string): string => (/[0-9]/.test(s) && /^[0-9Oo.,\-–—~<>≤≥↑↓HL%*\s]+$/.test(s) ? s.replace(/[Oo]/g, "0") : s);
/** 千分位：「4,260」「245,000」「1,234.5」（逗号后正好三位才算，「5,6」是小数逗号，不动） */
const thousands = (s: string): string => s.replace(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g, (m) => m.replace(/,/g, ""));

const FLAG: Record<string, "H" | "L"> = { H: "H", h: "H", "↑": "H", "\u9ad8": "H", L: "L", l: "L", "↓": "L", "\u4f4e": "L" };
const QUAL =
  /^(阴性|阳性|弱阳性|正常|异常|未检出|检出|痕量|neg(ative)?|pos(itive)?|normal|abnormal|trace|nil|none|absent|present|reactive|non-?reactive|borderline|equivocal|indeterminate|detected|not ?detected|few|rare|occasional|moderate|many|numerous|clear|hazy|cloudy|turbid|slightly ?turbid|yellow|pale ?yellow|light ?yellow|dark ?yellow|straw|amber|colou?rless|orange|red|brown|[1-4]\+|[+\-±]{1,4})$/i;
/** 有表头时，结果栏里短的文字结果（「Few」「Straw yellow」）也算定性结果：只要字母、空格、+-，不超过 24 个字 */
const SHORT_TEXT = /^[A-Za-z一-鿿][A-Za-z一-鿿 +\-/]{0,23}$/;
/** 结果印成范围（尿沉渣「0-1」「2-5」）：有表头、在结果栏里才算结果，原样当文字存 */
const RANGE_RESULT = /^(\d+(?:\.\d+)?)\s*[-–—~]\s*(\d+(?:\.\d+)?)$/;

export function parseValue(raw: string, inResultColumn = false): { v: number | string; cmp?: Item["cmp"]; flag?: "H" | "L" } | null {
  const s = thousands(digits(raw.normalize("NFKC").trim()));
  const m = /^(<=|>=|<|>|≤|≥)?\s*(-?\d+(?:\.\d+)?)\s*([HLhl↑↓高低])?\s*\*?$/.exec(s);
  if (m) {
    const c = m[1];
    const cmp = c === "≤" ? "<=" : c === "≥" ? ">=" : (c as Item["cmp"] | undefined);
    return { v: Number(m[2]), ...(cmp ? { cmp } : {}), ...(m[3] ? { flag: FLAG[m[3]] as "H" | "L" } : {}) };
  }
  if (inResultColumn) {
    const r = RANGE_RESULT.exec(s);
    if (r) return { v: `${r[1]}-${r[2]}` };
  }
  const q = /^(.*?)\s*([↑↓])?$/.exec(s);
  let text = (q?.[1] ?? s).trim();
  /* 带括号的：「阴性(-)」「弱阳性(±)」取括号前的字，「(+)」取括号里的符号 */
  const paren = /^(.*?)\s*[（(]\s*([^()（）]*?)\s*[)）]$/.exec(text);
  if (paren) {
    const base = (paren[1] ?? "").trim();
    const inner = (paren[2] ?? "").trim();
    if (!base && QUAL.test(inner)) text = inner;
    else if (QUAL.test(base)) text = base;
  }
  const flag = q?.[2] ? { flag: FLAG[q[2]] as "H" | "L" } : {};
  if (QUAL.test(text)) return { v: text, ...flag };
  if (inResultColumn && SHORT_TEXT.test(text) && /[a-z一-鿿]/i.test(text)) return { v: text.replace(/\s+/g, " "), ...flag };
  return null;
}

const REF = /^[(（]?\s*([<>≤≥]=?\s*)?\d+(\.\d+)?\s*([-–—~至]\s*\d+(\.\d+)?)?\s*[)）]?$/;
export const isRef = (raw: string): boolean => {
  const s = thousands(digits(raw.normalize("NFKC").trim()));
  return REF.test(s) && /[-–—~至<>≤≥]/.test(s);
};
export const refText = (raw: string): string =>
  thousands(digits(raw.normalize("NFKC")))
    .replace(/\s+/g, "")
    .replace(/[–—~至]/g, "-");

const UNIT = /^(?:[x×*]?10\^?\d+\s*\/\s*)?[a-zA-Zµμ%‰°]+(?:\s*\/\s*[a-zA-Zµμ0-9%.]+)*$|^[%‰]$|^[x×]?10\^?\d+\s*\/?$/;
/** OCR 常把单位认错的几种：「fL」的 L 掉了、「g/dL」的 g 认成 9 */
const UNIT_FIX: Record<string, string> = { f: "fL", fl: "fL", fi: "fL", "9/dL": "g/dL", "9/L": "g/L" };
export const unitText = (raw: string): string => {
  const u = raw.normalize("NFKC").replace(/μ/g, "µ").replace(/\s+/g, "");
  /* 「-」「—」是「没有单位」 */
  if (/^[-–—]+$/.test(u)) return "";
  return UNIT_FIX[u] ?? u;
};
const looksUnit = (raw: string): boolean => raw.length <= 16 && UNIT.test(raw.normalize("NFKC").trim());

const SKIP_PANEL = /^(sample|specimen|note|remark|样本|标本|备注|注|--|—)|end of|^[-–—*\s]+$/i;
/** 名称前面的记号：星号、井号、圆点、编号、列表的「- 」「o 」（拍照时 o 常认成 0） */
const cleanName = (s: string): string =>
  s
    .normalize("NFKC")
    .replace(/^[\s*#·•●○◦▪]+|\d+[.、)]\s*(?=\D)/g, "")
    .replace(/^[-–—]\s*(?=[A-Za-z一-鿿])/, "")
    .replace(/^[oO0]\s+(?=[A-Z])/, "")
    .trim();
/** 没有具体项目的行（「Other: None」）：用户 2026-11-17 定的，直接不要 */
const NO_ANALYTE = /^(others?|其他|其它)$/i;
const URINE = /urin|尿/i;
/** 只在尿检里才有的项目：一块表里有两项以上，就算没看到「尿」字（拍照只拍了表格），整块也是尿检 */
const URINE_ONLY =
  /specific\s*gravity|leukocyte\s*esterase|occult\s*blood|turbidity|urobilinogen|nitrite|ketone|epithelial|bacteria|mucous|mucus|crystal|\bcasts?\b|比重|潜血|隐血|亚硝酸盐|尿胆原|酮体|上皮细胞|管型|结晶/i;
/** 表格到此为止：表下面的备注、签名栏（「Reported By」后面的人名会被当成文字结果） */
const TABLE_END =
  /^(remarks?|comments?|reported\s*by|approved\s*by|authori[sz]ed\s*by|verified\s*by|checked\s*by|signature|end\s*of\s*report|报告者|报告人|审核者|审核人|检验者|檢驗者|審核者)(?![a-z])/i;

/** 名称里写着倍数（「RBC (x10^6)」），单位只印了「Cells/uL」：倍数挪进单位，名称去掉它 */
function scaleFromName(name: string, unit: string): { name: string; unit: string } {
  const m = /\(?\s*[x×*]\s*10\s*\^?\s*(\d{1,2})\s*\)?/i.exec(name);
  if (!m) return { name, unit };
  const per = /^(?:cells?)?\/(u|µ)l$|^(?:cells?)?\/(mm3|cumm)$/i.exec(unit);
  if (!per && unit) return { name, unit };
  return { name: name.replace(m[0], "").trim(), unit: `10^${m[1]}/${per?.[2] ? "mm3" : "uL"}` };
}

/* ---------- 表头 ---------- */

interface Head {
  cols: Col[];
  bottom: number;
  top: number;
}

function findColumns(lines: readonly OcrLine[]): Head | null {
  const hits = lines.flatMap((l) => {
    const kind = kindOf(l.text);
    return kind ? [{ kind, l }] : [];
  });
  /* 表头：竖向 100 px 内至少出现 3 种不同的栏目名；取最靠上的那一簇 */
  for (const h of [...hits].sort((a, b) => a.l.box.y - b.l.box.y)) {
    const near = hits.filter((x) => Math.abs(x.l.box.y - h.l.box.y) <= Math.max(100, h.l.box.h * 3));
    if (new Set(near.map((n) => n.kind)).size < 3 || !near.some((n) => n.kind === "result")) continue;
    const cols: Col[] = [];
    for (const n of near.sort((a, b) => a.l.box.x - b.l.box.x))
      if (!cols.some((c) => Math.abs(c.left - n.l.box.x) < n.l.box.h * 2))
        cols.push({ kind: n.kind, left: n.l.box.x, mid: cx(n.l.box), half: n.l.box.w / 2 });
    return { cols, bottom: Math.max(...near.map((n) => n.l.box.y + n.l.box.h)), top: Math.min(...near.map((n) => n.l.box.y)) };
  }
  return null;
}

/** 一行表头里第一种栏目又出现了：从那里拆成左右两块 */
function splitBlocks(cols: readonly Col[]): Col[][] {
  const first = cols[0]?.kind;
  const blocks: Col[][] = [[]];
  for (const c of cols) {
    const cur = blocks[blocks.length - 1] as Col[];
    if (cur.length && c.kind === first) blocks.push([c]);
    else cur.push(c);
  }
  return blocks;
}

/* ---------- 读表 ---------- */

/** 读出整张表。lines 是 OCR 的结果（原图坐标）。 */
export function readTable(input: readonly OcrLine[]): Table {
  const lines = deskew(input, skewOf(input));
  const head = findColumns(lines);
  if (!head) return { items: readBlock(lines, null, false), header: false };
  const title = lines.filter((l) => l.box.y + l.box.h <= head.top + 4 && URINE.test(l.text)).length > 0;
  const below = lines.filter((l) => cy(l.box) > head.bottom);
  const blocks = splitBlocks(head.cols);
  if (blocks.length === 1) return { items: readBlock(below, head.cols, title), header: true };
  /* 每块的左界：这块第一栏的左边和上一块最后一栏的右边之间的中点 */
  const starts = blocks.map((b, i) => {
    if (i === 0) return -Infinity;
    const prev = blocks[i - 1] as Col[];
    const last = prev[prev.length - 1] as Col;
    return (last.mid + last.half + (b[0] as Col).left) / 2;
  });
  const items = blocks.flatMap((b, i) => {
    const lo = starts[i] as number;
    const hi = starts[i + 1] ?? Infinity;
    return readBlock(
      below.filter((l) => cx(l.box) >= lo && cx(l.box) < hi),
      b,
      title,
    );
  });
  return { items, header: true };
}

function readBlock(lines: readonly OcrLine[], cols: readonly Col[] | null, urineTitle: boolean): Item[] {
  const rows = groupRows(lines);
  const items: Item[] = [];
  let panel: string | undefined;
  let pendingName = "";

  /** 先按中心对：格子的中心落在某个表头的范围里（居中排的列）；对不上再按左边：落在哪一栏的左边以右 */
  const colOf = (l: OcrLine): Kind | null => {
    if (!cols) return null;
    const c = cx(l.box);
    /* 几栏都够得着时，按「离中心的距离 ÷ 表头半宽」取最近的（宽表头的栏容得下更偏的格子） */
    let best: Col | undefined;
    const rel = (k: Col) => Math.abs(c - k.mid) / Math.max(k.half, 1);
    for (const k of cols) if (Math.abs(c - k.mid) <= k.half + l.box.h && (!best || rel(k) < rel(best))) best = k;
    if (best) return best.kind;
    const tol = l.box.h * 0.8;
    let hit: Col | undefined;
    for (const k of cols) if (k.left <= l.box.x + tol) hit = k;
    return hit ? hit.kind : (cols[0]?.kind ?? null);
  };

  for (const r of rows) {
    if (cols && r.cells.some((l) => TABLE_END.test(l.text.normalize("NFKC").trim()))) break;
    const cell: Partial<Record<Kind, OcrLine[]>> = {};
    if (cols) {
      for (const l of r.cells) {
        let k = colOf(l) ?? "other";
        /* 单独一格的高低标记（「4,260  L」的 L 落在单位栏边上）归给结果 */
        if (k !== "result" && /^[HL↑↓]$/.test(l.text.trim()) && cell.result?.length) k = "result";
        cell[k] = [...(cell[k] ?? []), l];
      }
    } else {
      /* 没有表头：按内容猜 */
      const rest = [...r.cells];
      const name = rest.filter((l) => !parseValue(l.text) && !isRef(l.text) && !looksUnit(l.text));
      const vi = rest.findIndex((l) => parseValue(l.text));
      if (name.length && vi >= 0 && (name[0] as OcrLine).box.x < (rest[vi] as OcrLine).box.x) cell.name = [name[0] as OcrLine];
      else if (!name.length || vi < 0) cell.name = name.slice(0, 1);
      if (vi >= 0) {
        cell.result = [rest[vi] as OcrLine];
        const after = rest.slice(vi + 1);
        const ri = after.findIndex((l) => isRef(l.text));
        if (ri >= 0) cell.ref = [after[ri] as OcrLine];
        const ui = after.findIndex((l, i) => i !== ri && looksUnit(l.text));
        if (ui >= 0) cell.unit = [after[ui] as OcrLine];
      } else if (!cell.name) cell.name = rest.slice(0, 1);
    }
    const join = (k: Kind) =>
      (cell[k] ?? [])
        .map((l) => l.text)
        .join(" ")
        .trim();
    const nameText = cleanName(join("name"));
    const resText = join("result");
    const refRaw = join("ref");
    const unitRaw = join("unit");
    const parsed = resText ? parseValue(resText, !!cols) : null;

    if (!parsed) {
      /* 没有结果的行：套组标题（可以带参考范围，如「Anti-HBs  < 8 = Negative」）、换行的名称或单位、备注 */
      if (!resText && !nameText && unitRaw && items.length) {
        const last = items[items.length - 1] as Item;
        if (last.unit.endsWith("/")) last.unit += unitText(unitRaw);
        continue;
      }
      if (nameText && !resText && !unitRaw && nameText.length <= 40 && !SKIP_PANEL.test(nameText) && /[a-zA-Z一-鿿]/.test(nameText))
        pendingName = nameText;
      continue;
    }
    const name0 = nameText || pendingName;
    if (!name0) continue;
    /* 上一行只有名字、这一行有数没有名字，是名称折成了两行；上一行只有名字、这一行有名字有数，上一行是套组标题 */
    if (pendingName && nameText) panel = pendingName;
    pendingName = "";
    if (NO_ANALYTE.test(name0)) continue;
    const box = r.cells.reduce<Box>(
      (b, l) => {
        const x = Math.min(b.x, l.box.x);
        const y = Math.min(b.y, l.box.y);
        return { x, y, w: Math.max(b.x + b.w, l.box.x + l.box.w) - x, h: Math.max(b.y + b.h, l.box.y + l.box.h) - y };
      },
      { ...(r.cells[0] as OcrLine).box },
    );
    const { name, unit } = scaleFromName(name0, unitRaw ? unitText(unitRaw) : "");
    const urine = urineTitle || (panel !== undefined && URINE.test(panel));
    items.push({
      name,
      ...(panel ? { panel } : {}),
      ...(urine ? { specimen: "urine" as const } : {}),
      v: parsed.v,
      ...(parsed.cmp ? { cmp: parsed.cmp } : {}),
      unit,
      ...(refRaw ? { ref: refText(refRaw) } : {}),
      ...(parsed.flag ? { flag: parsed.flag } : {}),
      text: (["name", "result", "ref", "unit"] as const).flatMap((k) => (cell[k] ?? []).map((l) => l.text)).join("  "),
      box,
    });
  }
  if (items.filter((i) => URINE_ONLY.test(i.name)).length >= 2) for (const i of items) i.specimen = "urine";
  return items;
}
