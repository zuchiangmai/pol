/* 月历：照 shadcn/ui 的 Calendar 抄进来（react-day-picker 9 打底，方向键、翻月、读屏都照它的），外观改用 calendar.css 和设计变量。
   lang 是界面的语言（BCP 47，i18n 的 locale()）：月份、星期的写法和一周从哪天排起跟着它；
   timeZone 写了就按那个时区算哪天是哪天、哪天是今天（活动按活动的时区），selected 要用同一时区的 TZDate。其余照 DayPicker */
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef } from "react";
import { type DayButtonProps, DayPicker, type DayPickerProps, type Locale } from "react-day-picker";
import { de, enUS, es, fr, hi, id, ja, ko, pt, ru, th, vi, zhCN, zhHK, zhTW } from "react-day-picker/locale";
import "@pol/ui-theme/tokens.css";
import "./calendar.css";

const LOCALES: Record<string, Locale> = { de, en: enUS, es, fr, hi, id, ja, ko, pt, ru, th, vi };

/* 界面的语言换成月历的语言：繁体（台、港）、简体分开；没有的（缅甸文）用英文 */
export function dayLocale(lang = "zh-Hans"): Locale {
  const l = lang.toLowerCase();
  if (l.startsWith("zh")) return /hk|mo/.test(l) ? zhHK : /hant|tw/.test(l) ? zhTW : zhCN;
  return LOCALES[l.split("-")[0] ?? ""] || enUS;
}

export type CalendarProps = DayPickerProps & { lang?: string };

export function Calendar({ lang, className, classNames, showOutsideDays = true, components, ...props }: CalendarProps) {
  return (
    <DayPicker
      locale={dayLocale(lang)}
      showOutsideDays={showOutsideDays}
      className={className ? `ui-calendar ${className}` : "ui-calendar"}
      classNames={{
        months: "ui-cal-months",
        month: "ui-cal-month",
        nav: "ui-cal-nav",
        button_previous: "ui-cal-navb",
        button_next: "ui-cal-navb",
        month_caption: "ui-cal-caption",
        caption_label: "ui-cal-label",
        month_grid: "ui-cal-grid",
        weekdays: "ui-cal-weekdays",
        weekday: "ui-cal-weekday",
        week: "ui-cal-week",
        day: "ui-cal-day",
        today: "ui-cal-today",
        selected: "ui-cal-selected",
        outside: "ui-cal-outside",
        disabled: "ui-cal-disabled",
        hidden: "ui-cal-hidden",
        ...classNames,
      }}
      components={{
        Chevron: CalendarChevron,
        DayButton: CalendarDayButton,
        ...components,
      }}
      {...props}
    />
  );
}

/* 翻月的箭头：往前是左箭头，别的是右箭头 */
function CalendarChevron({ orientation }: { orientation?: "up" | "down" | "left" | "right" | undefined }) {
  return orientation === "left" ? <ChevronLeft aria-hidden /> : <ChevronRight aria-hidden />;
}

/* 一天一个按钮：方向键走到哪天，焦点跟到哪天 */
export function CalendarDayButton({ day, modifiers, className, ...props }: DayButtonProps) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (modifiers.focused) ref.current?.focus();
  }, [modifiers.focused]);
  return <button ref={ref} type="button" className={className ? `ui-cal-b ${className}` : "ui-cal-b"} {...props} />;
}
