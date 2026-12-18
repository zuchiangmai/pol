import { sameUnit } from "./unit.ts";

interface RefRange {
  lo?: number;
  hi?: number;
  open?: true;
}

const NUM = "(-?\\d+(?:\\.\\d+)?)";
const BETWEEN = new RegExp(`^${NUM}\\s*[-–—~～]\\s*${NUM}(.*)$`);
const BOUND = new RegExp(`^(<=|>=|<|>|≤|≥)\\s*${NUM}(.*)$`);

export function parseRange(ref: string, unit = ""): RefRange | null {
  const s = ref.normalize("NFKC").replace(/\s+/g, " ").trim();
  const fits = (rest: string | undefined): boolean => {
    const u = (rest ?? "").trim();
    return !u || (!!unit.trim() && sameUnit(u, unit));
  };
  const b = BETWEEN.exec(s);
  if (b) {
    const lo = Number(b[1]);
    const hi = Number(b[2]);
    return lo <= hi && fits(b[3]) ? { lo, hi } : null;
  }
  const one = BOUND.exec(s);
  if (!one || !fits(one[3])) return null;
  const x = Number(one[2]);
  const open = one[1] === "<" || one[1] === ">" ? { open: true as const } : {};
  return one[1]?.startsWith("<") || one[1] === "≤" ? { hi: x, ...open } : { lo: x, ...open };
}

export function sideOf(v: number, r: RefRange): "H" | "L" | null {
  if (r.lo !== undefined && (v < r.lo || (r.open && v === r.lo))) return "L";
  if (r.hi !== undefined && (v > r.hi || (r.open && v === r.hi))) return "H";
  return null;
}
