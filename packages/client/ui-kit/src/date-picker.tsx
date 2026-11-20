/* 日期框：照 shadcn/ui 的 Date Picker 拼（浮层 + 月历），框本身能打字。
   value 是那一天「年-月-日」（2026-11-08），按 timeZone 那个时区算；lang 是界面的语言，框里照它写「11月8日周日」，不是今年的带上年。
   点进框里弹出月历，点一天就换；也可以直接打「2026-11-8」「11/8」「11月8日」（只写两个数时，月、日的先后照语言），回车或离开框算数，
   认不出来就回到原来那一天。from 写了（「年-月-日」，同样按 timeZone），月历上早于它的日子点不了（只能挑今天以后）；打的字照样交出去，由用的人说行不行。
   名字给 aria-label，invalid 标红 */
import { type InputHTMLAttributes, useRef, useState } from "react";
import { TZDate } from "react-day-picker";
import { Calendar } from "./calendar.tsx";
import { given } from "./given.ts";
import { Popover, PopoverAnchor, PopoverContent } from "./popover.tsx";
import "@pol/ui-theme/tokens.css";
import "./date-picker.css";

const two = (n: number) => String(n).padStart(2, "0");
const keyOf = (y: number, m: number, d: number) => `${y}-${two(m)}-${two(d)}`;
/* A part the key does not have is NaN, which no real day has. */
const partsOf = (key: string): [number, number, number] => {
  const [y = Number.NaN, m = Number.NaN, d = Number.NaN] = key.split("-").map(Number);
  return [y, m, d];
};

/* 这一天在不在：2 月 30 日这种不算 */
function real(y: number, m: number, d: number) {
  const t = new Date(Date.UTC(y, m - 1, d));
  return y >= 1000 && t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/* 这门语言只写月、日时，日在不在月前面（德文 24.12.） */
function dayFirst(lang: string) {
  try {
    const types = new Intl.DateTimeFormat(lang, { month: "numeric", day: "numeric" }).formatToParts(0).map((p) => p.type);
    return types.indexOf("day") < types.indexOf("month");
  } catch {
    return false;
  }
}

/* 打的字认成哪一天；认不出来给空。year 是只写了月、日时用的年 */
export function parseDay(text: string, lang: string, year: number): string {
  const n = text.match(/\d+/g) || [];
  const [first = "", second = "", third = ""] = n;
  let y = year,
    m: number,
    d: number;
  if (n.length === 3 && first.length === 4) [y, m, d] = [Number(first), Number(second), Number(third)];
  else if (n.length === 3 || n.length === 2) {
    const [a, b] = [Number(first), Number(second)];
    [m, d] = dayFirst(lang) ? [b, a] : [a, b];
    if (n.length === 3) y = third.length === 2 ? 2000 + Number(third) : Number(third);
  } else return "";
  return real(y, m, d) ? keyOf(y, m, d) : "";
}

const yearIn = (tz?: string) => Number(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric" }).format(Date.now()));

/* 给人看的那一天：11月8日周日 / Sun, Nov 8；不是今年的带上年 */
export function dayText(key: string, lang: string, tz?: string) {
  const [y, m, d] = partsOf(key);
  if (!real(y, m, d)) return "";
  const opts: Intl.DateTimeFormatOptions = { timeZone: "UTC", month: "short", day: "numeric", weekday: "short" };
  if (y !== yearIn(tz)) opts.year = "numeric";
  let f: Intl.DateTimeFormat;
  try {
    f = new Intl.DateTimeFormat(lang, opts);
  } catch {
    f = new Intl.DateTimeFormat("en", opts);
  }
  return f.format(Date.UTC(y, m - 1, d));
}

export type DatePickerProps = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "lang"> & {
  value: string;
  onChange: (key: string) => void;
  lang?: string;
  timeZone?: string;
  /* 最早能点的那一天 */
  from?: string;
  invalid?: boolean;
};

export function DatePicker({ value, onChange, lang = "zh-Hans", timeZone, from, invalid, className, ...rest }: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  /* 弹出的月历；按 ↓ 时焦点进到它里面 */
  const pop = useRef<HTMLDivElement>(null);
  /* 正在打的字；没在打时是 null，框里写 value 那一天 */
  const [draft, setDraft] = useState<string | null>(null);
  const [y, m, d] = partsOf(value);
  const has = real(y, m, d);
  const noon = (yy: number, mm: number, dd: number) => (timeZone ? new TZDate(yy, mm - 1, dd, 12, timeZone) : new Date(yy, mm - 1, dd, 12));
  const selected = has ? noon(y, m, d) : undefined;
  const [fy, fm, fd] = from ? partsOf(from) : [Number.NaN, Number.NaN, Number.NaN];
  const first = from && real(fy, fm, fd) ? noon(fy, fm, fd) : undefined;
  const [month, setMonth] = useState<Date | undefined>(selected);

  const commit = () => {
    if (draft === null) return;
    const key = parseDay(draft, lang, has ? y : yearIn(timeZone));
    setDraft(null);
    if (key && key !== value) onChange(key);
  };
  const show = (on: boolean) => {
    if (on) setMonth(selected);
    setOpen(on);
  };
  return (
    <Popover open={open} onOpenChange={show}>
      <PopoverAnchor asChild>
        <input
          ref={box}
          type="text"
          role="combobox"
          autoComplete="off"
          className={className ? `ui-datebox ${className}` : "ui-datebox"}
          aria-invalid={invalid || undefined}
          aria-haspopup="dialog"
          aria-expanded={open}
          value={draft ?? dayText(value, lang, timeZone)}
          onClick={() => show(true)}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
              setOpen(false);
            } else if (e.key === "Escape" && draft !== null) setDraft(null);
            else if (e.key === "ArrowDown" && open) {
              e.preventDefault();
              pop.current
                ?.querySelector<HTMLElement>(
                  ".ui-cal-selected:not(.ui-cal-disabled) button, .ui-cal-day:not(.ui-cal-outside):not(.ui-cal-disabled) button",
                )
                ?.focus();
            }
          }}
          {...rest}
        />
      </PopoverAnchor>
      <PopoverContent
        ref={pop}
        className="ui-datepop"
        aria-label={rest["aria-label"]}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={(e) => {
          /* 点的是框自己：留着开，不先收起再弹出 */
          if (e.target === box.current) e.preventDefault();
        }}
      >
        <Calendar
          lang={lang}
          mode="single"
          {...given({ timeZone, month, selected, disabled: first ? { before: first } : undefined })}
          onMonthChange={setMonth}
          onSelect={(day) => {
            setDraft(null);
            setOpen(false);
            if (day) {
              const key = keyOf(day.getFullYear(), day.getMonth() + 1, day.getDate());
              if (key !== value) onChange(key);
            }
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
