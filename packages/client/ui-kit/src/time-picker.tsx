import { Command } from "cmdk";
import { type InputHTMLAttributes, useRef, useState } from "react";
import { given } from "./given.ts";
import { Popover, PopoverAnchor, PopoverContent } from "./popover.tsx";
import type { Tone } from "./tone.ts";
import "@pol/ui-theme/tokens.css";
import "./time-picker.css";

const two = (n: number) => String(n).padStart(2, "0");
const hmOf = (min: number) => `${two(Math.floor(min / 60))}:${two(min % 60)}`;
const minOf = (hm: string) => {
  const m = /^(\d{2}):(\d{2})$/.exec(hm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};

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
  step?: number;
  min?: string;
  invalid?: boolean;
  /** A palette laid over the open list. */
  tone?: Tone | undefined;
};

export function TimePicker({ value, onChange, lang = "zh-Hans", step = 30, min, invalid, className, tone, ...rest }: TimePickerProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [lit, setLit] = useState("");
  const box = useRef<HTMLInputElement>(null);
  const from = min ? minOf(min) : Number.NaN;
  const slots = Array.from({ length: Math.ceil(1440 / step) }, (_, i) => hmOf(i * step)).filter((x) => !(minOf(x) < from));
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
          tone={tone}
          onOpenAutoFocus={(e) => {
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
