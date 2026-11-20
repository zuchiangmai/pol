/* 钟点框：照 shadcn/ui 的 Combobox 拼（浮层 + cmdk 的列表），框本身能打字。框里和单子里都写上午、下午，钟点不补零（2:00 PM、下午2:00，照 Intl 和 lang）。
   value 是「时:分」（17:00，24 小时）；lang 是界面的语言，单子里上午、下午的写法跟着它。
   点进框里弹出每 step 分钟一项的单子（默认半小时），方向键挪、回车或点一下选；也可以直接打任何一分钟（17:15、1715，也认 6:45pm、下午3:30），
   回车或离开框算数，认不出来就回到原来的钟点。min 写了，单子里早于它的不列（选今天时不列已经过了的钟点）；打的字照样交出去，由用的人说行不行。
   名字给 aria-label，invalid 标红 */
import { Command } from "cmdk";
import { type InputHTMLAttributes, useRef, useState } from "react";
import { given } from "./given.ts";
import { Popover, PopoverAnchor, PopoverContent } from "./popover.tsx";
import "@pol/ui-theme/tokens.css";
import "./time-picker.css";

const two = (n: number) => String(n).padStart(2, "0");
const hmOf = (min: number) => `${two(Math.floor(min / 60))}:${two(min % 60)}`;
const minOf = (hm: string) => {
  const m = /^(\d{2}):(\d{2})$/.exec(hm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};

/* 框里、单子里怎么写一个钟点：上午、下午，钟点不补零（2:00 PM、下午2:00） */
export function slotText(hm: string, lang: string) {
  const min = minOf(hm);
  if (!Number.isFinite(min)) return "";
  const opts: Intl.DateTimeFormatOptions = { timeZone: "UTC", hour: "numeric", minute: "2-digit", hourCycle: "h12" };
  let f: Intl.DateTimeFormat;
  try {
    f = new Intl.DateTimeFormat(lang, opts);
  } catch {
    f = new Intl.DateTimeFormat("en", opts);
  }
  return f.format(Date.UTC(2000, 0, 1, 0, min));
}

/* 这门语言的上午、下午怎么写（英文的 am、pm 总认） */
function periods(lang: string) {
  const mark = (h: number) => {
    try {
      const p = new Intl.DateTimeFormat(lang, { timeZone: "UTC", hour: "numeric", hourCycle: "h12" }).formatToParts(
        Date.UTC(2000, 0, 1, h),
      );
      return (p.find((x) => x.type === "dayPeriod")?.value || "").toLowerCase().replace(/\s|\./g, "");
    } catch {
      return "";
    }
  };
  return { am: ["am", mark(1)].filter(Boolean), pm: ["pm", mark(13)].filter(Boolean) };
}

/* 打的字认成哪个钟点；认不出来给空 */
export function parseTime(text: string, lang: string): string {
  const s = text.toLowerCase().replace(/\s|\./g, "");
  const { am, pm } = periods(lang);
  const isPm = pm.some((x) => s.includes(x)),
    isAm = !isPm && am.some((x) => s.includes(x));
  const n = s.match(/\d+/g) || [];
  let h: number, m: number;
  if (n.length === 1 && n[0].length >= 3) [h, m] = [Number(n[0].slice(0, -2)), Number(n[0].slice(-2))];
  else if (n.length === 1) [h, m] = [Number(n[0]), 0];
  else if (n.length === 2) [h, m] = [Number(n[0]), Number(n[1])];
  else return "";
  if (isPm || isAm) {
    if (h < 1 || h > 12) return "";
    h = (h % 12) + (isPm ? 12 : 0);
  }
  return h < 24 && m < 60 ? hmOf(h * 60 + m) : "";
}

export type TimePickerProps = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "lang" | "type"> & {
  value: string;
  onChange: (hm: string) => void;
  lang?: string;
  /* 单子里隔几分钟一项 */
  step?: number;
  /* 单子里最早的一项（「时:分」）；早于它的不列 */
  min?: string;
  invalid?: boolean;
};

export function TimePicker({ value, onChange, lang = "zh-Hans", step = 30, min, invalid, className, ...rest }: TimePickerProps) {
  const [open, setOpen] = useState(false);
  /* 正在打的字；没在打时是 null，框里写 value */
  const [draft, setDraft] = useState<string | null>(null);
  /* 单子里亮着的那一项 */
  const [lit, setLit] = useState("");
  const box = useRef<HTMLInputElement>(null);
  const from = min ? minOf(min) : Number.NaN;
  const slots = Array.from({ length: Math.ceil(1440 / step) }, (_, i) => hmOf(i * step)).filter((x) => !(minOf(x) < from));
  /* 最接近 hm、不早于它的那一项（过了最后一项就是最后一项） */
  const near = (hm: string) => {
    const at = minOf(hm);
    if (!Number.isFinite(at)) return slots[0] || "";
    return slots.find((x) => minOf(x) >= at) || slots[slots.length - 1] || "";
  };

  const show = (on: boolean) => {
    if (on && !open) setLit(near(value));
    setOpen(on);
  };
  const pick = (hm: string) => {
    setDraft(null);
    setOpen(false);
    if (hm && hm !== value) onChange(hm);
  };
  const commit = () => {
    if (draft === null) return;
    pick(parseTime(draft, lang));
  };

  return (
    <Popover open={open} onOpenChange={show}>
      <Command shouldFilter={false} loop value={lit} onValueChange={setLit} className="ui-time" {...given({ label: rest["aria-label"] })}>
        <PopoverAnchor asChild>
          <Command.Input
            ref={box}
            autoComplete="off"
            className={className ? `ui-timebox ${className}` : "ui-timebox"}
            aria-invalid={invalid || undefined}
            aria-expanded={open}
            value={draft ?? slotText(value, lang)}
            onValueChange={(text) => {
              setDraft(text);
              show(true);
              const hm = parseTime(text, lang);
              if (hm) setLit(near(hm));
            }}
            onClick={() => show(true)}
            onBlur={commit}
            onKeyDown={(e) => {
              /* 打过字：回车认打的字；没打过字（或者用方向键挪过）：交给 cmdk 选亮着的那一项 */
              if (e.key === "Enter" && draft !== null) {
                e.preventDefault();
                commit();
              } else if (e.key === "Enter" && !open) e.preventDefault();
              else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                setDraft(null);
                if (!open) {
                  e.preventDefault();
                  show(true);
                }
              } else if (e.key === "Escape") setDraft(null);
            }}
            {...rest}
          />
        </PopoverAnchor>
        <PopoverContent
          className="ui-timepop"
          onOpenAutoFocus={(e) => {
            /* 焦点留在框里；单子滚到亮着的那一项，放在中间 */
            e.preventDefault();
            const pop = e.currentTarget as HTMLElement;
            requestAnimationFrame(() => {
              const it = pop.querySelector<HTMLElement>("[data-selected='true']");
              if (it) pop.scrollTop = it.offsetTop - (pop.clientHeight - it.offsetHeight) / 2;
            });
          }}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => {
            if (e.target === box.current) e.preventDefault();
          }}
        >
          <Command.List className="ui-time-list">
            {slots.map((hm) => (
              <Command.Item key={hm} value={hm} className="ui-time-item" onMouseDown={(e) => e.preventDefault()} onSelect={pick}>
                {slotText(hm, lang)}
              </Command.Item>
            ))}
          </Command.List>
        </PopoverContent>
      </Command>
    </Popover>
  );
}
