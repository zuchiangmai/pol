/* 时区：照 Luma 写「时差 城市 · 国家」（GMT+07:00 Bangkok · 泰国），国家照 lang 写（zone-country.ts 查国家代码，Intl.DisplayNames 起名字），UTC、Etc/* 不写国家。
   按钮上一行粗的时差、一行「城市 · 国家」，点开是带输入框的浮层（combobox.tsx），列出 Intl 认得的全部时区。
   一项一行，写法和按钮一样；按现在的时差从西往东排，最上面先放现在选的和这台设备的。字长了就折行，不省略。
   浏览器给的旧名（Asia/Calcutta）换成现在的名字（Asia/Kolkata）。打字按城市、时区名、国家（中文、英文都认）、时差（GMT+7、GMT+07:00、UTC+7、+7、+5:30）、照 lang 写的通称（印度支那时间）筛；
   点一项、或挪到一项回车就换，打了字直接回车换成第一项。名字给 label，按钮的样子由用的人加 className。
   zoneSuffix：活动的时间照活动的时区写，那一刻和看的人这台设备的时差不一样时，后面跟一个「 (GMT-11:00)」 */
import { Globe } from "lucide-react";
import { useMemo, useState } from "react";
import { Combobox, type ComboboxItem } from "./combobox.tsx";
import { countryOf } from "./zone-country.ts";
import "@pol/ui-theme/tokens.css";
import "./zone-picker.css";

/* 浏览器给的有些还是改名以前的旧名（CLDR 的，Asia/Calcutta），换成 IANA 现在的名字 */
const RENAMED: Record<string, string> = {
  "Africa/Asmera": "Africa/Asmara",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
  "America/Catamarca": "America/Argentina/Catamarca",
  "America/Coral_Harbour": "America/Atikokan",
  "America/Cordoba": "America/Argentina/Cordoba",
  "America/Godthab": "America/Nuuk",
  "America/Indianapolis": "America/Indiana/Indianapolis",
  "America/Jujuy": "America/Argentina/Jujuy",
  "America/Louisville": "America/Kentucky/Louisville",
  "America/Mendoza": "America/Argentina/Mendoza",
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Rangoon": "Asia/Yangon",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Atlantic/Faeroe": "Atlantic/Faroe",
  "Europe/Kiev": "Europe/Kyiv",
  "Pacific/Enderbury": "Pacific/Kanton",
  "Pacific/Ponape": "Pacific/Pohnpei",
  "Pacific/Truk": "Pacific/Chuuk",
};
export const ianaOf = (tz: string) => RENAMED[tz] || tz;

/* Intl 认得的全部时区，用现在的名字（不含 UTC，补上） */
export function allZones(): string[] {
  try {
    return [...new Set([...Intl.supportedValuesOf("timeZone").map(ianaOf), "UTC"])];
  } catch {
    return ["UTC"];
  }
}

/* 这个时区在 at 那一刻的时差（分钟），和照 Luma 写的样子：GMT+07:00、GMT+05:30、GMT-03:00，零是 GMT+00:00 */
/* 每个时区的格式器造一次留着：造一个在手机上要零点几毫秒，活动列表每张卡片每画一次要问两三回，三百场就是上千回。
   时区名有的是别人写的，最多留这么多个，满了从头留 */
const offsetFmts = new Map<string, Intl.DateTimeFormat>();
const offsetFmt = (tz: string) => {
  let f = offsetFmts.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "shortOffset" });
    if (offsetFmts.size >= 512) offsetFmts.clear();
    offsetFmts.set(tz, f);
  }
  return f;
};
function minutesAt(tz: string, at: number) {
  try {
    const v =
      offsetFmt(tz)
        .formatToParts(at)
        .find((p) => p.type === "timeZoneName")?.value || "";
    const m = /([+-])(\d+)(?::(\d+))?/.exec(v);
    return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0)) : 0;
  } catch {
    return 0;
  }
}
const two = (n: number) => String(n).padStart(2, "0");
const gmt = (m: number) => {
  const a = Math.abs(m);
  return `GMT${m < 0 ? "-" : "+"}${two(Math.floor(a / 60))}:${two(a % 60)}`;
};
export function offsetText(tz: string, at = Date.now()) {
  return gmt(minutesAt(tz, at));
}
/* 搜时差时也认短的写法：GMT+7、UTC+7、+5:30 */
const shortOff = (m: number) => {
  const a = Math.abs(m);
  return `${m < 0 ? "-" : "+"}${Math.floor(a / 60)}${a % 60 ? `:${two(a % 60)}` : ""}`;
};
/* 这台设备的时区，说不出就是空的 */
const localZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
};
/* 活动时间后面跟的：at 那一刻活动的时区和这台设备的时差一样就不写，不一样写「 (GMT-11:00)」。
   这台设备那一刻的时差直接问 Date（不为它造格式器：活动列表每张卡片每画一次都要问） */
export function zoneSuffix(tz: string, at = Date.now()) {
  const off = offsetText(ianaOf(tz), at);
  return off === gmt(-new Date(at).getTimezoneOffset()) ? "" : ` (${off})`;
}

/* 时区名里的城市：Asia/Ho_Chi_Minh → Ho Chi Minh */
export const cityOf = (tz: string) => (tz.split("/").pop() || tz).replace(/_/g, " ");

/* 时区所在的国家，照 lang 写（泰国、Thailand）；UTC、Etc/* 这些不属于哪国的给空的 */
const regions = new Map<string, Intl.DisplayNames | null>();
export function countryName(tz: string, lang: string) {
  const cc = countryOf(ianaOf(tz));
  if (!cc) return "";
  if (!regions.has(lang)) {
    try {
      regions.set(lang, new Intl.DisplayNames([lang], { type: "region" }));
    } catch {
      regions.set(lang, null);
    }
  }
  return regions.get(lang)?.of(cc) || cc;
}
/* 城市 · 国家：Bangkok · 泰国；没有国家就只写城市 */
export function placeOf(tz: string, lang: string) {
  const c = countryName(tz, lang);
  return c ? `${cityOf(ianaOf(tz))} · ${c}` : cityOf(ianaOf(tz));
}
/* 按钮、单子上的一行：GMT+07:00 Bangkok · 泰国 */
export const zoneLabel = (tz: string, at = Date.now(), lang = "zh-Hans") => `${offsetText(tz, at)} ${placeOf(tz, lang)}`;

/* 时区的通称（印度支那时间、Japan Standard Time），认不出就写时区名 */
export function zoneName(tz: string, lang: string) {
  try {
    return (
      new Intl.DateTimeFormat(lang, { timeZone: tz, timeZoneName: "longGeneric" }).formatToParts(0).find((p) => p.type === "timeZoneName")
        ?.value || tz
    );
  } catch {
    return tz;
  }
}

type Row = { tz: string; off: string; at: number; name: string; find: string };

export type ZonePickerProps = {
  value: string;
  onChange: (tz: string) => void;
  /* 按钮和浮层念的名字 */
  label: string;
  placeholder?: string;
  lang?: string;
  className?: string;
};

export function ZonePicker({ value, onChange, label, placeholder, lang = "zh-Hans", className }: ZonePickerProps) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  /* 打开时排一次：四百多个时区，各算时差和通称 */
  const rows = useMemo<Row[]>(() => {
    if (!open) return [];
    const now = Date.now();
    return allZones()
      .map((tz) => {
        const at = minutesAt(tz, now),
          off = offsetText(tz, now),
          name = zoneName(tz, lang),
          short = shortOff(at);
        const lands = [lang, "zh-Hans", "en"].map((l) => countryName(tz, l));
        const find = [cityOf(tz), tz, off, off.replace("GMT", "UTC"), `GMT${short}`, `UTC${short}`, name, ...lands];
        return { tz, off, at, name, find: find.join(" ").toLowerCase() };
      })
      .sort((a, b) => a.at - b.at || cityOf(a.tz).localeCompare(cityOf(b.tz)));
  }, [open, lang]);
  const item = (r: Row): ComboboxItem => ({ value: r.tz, label: `${r.off} ${placeOf(r.tz, lang)}`, title: r.tz });
  const want = q.trim().toLowerCase().replace(/\s+/g, " ");
  const found = want ? rows.filter((r) => r.find.includes(want) || r.find.includes(want.replace(/ /g, "_"))) : rows;
  /* 说不出这台设备的时区就不列 */
  const here = localZone();
  /* 选的那个在最上面，这台设备的时区跟在后面（rows 按时差排，不能照它的次序） */
  const top = want
    ? []
    : [ianaOf(value), ianaOf(here)]
        .filter((z, i, all) => z && all.indexOf(z) === i)
        .map((z) => rows.find((r) => r.tz === z))
        .filter((r): r is Row => !!r);
  const show = (on: boolean) => {
    setOpen(on);
    if (!on) setQ("");
  };
  const pick = (tz: string) => {
    show(false);
    if (tz && tz !== ianaOf(value)) onChange(tz);
  };
  return (
    <Combobox
      open={open}
      onOpenChange={show}
      trigger={
        <button type="button" className={className ? `ui-zone ${className}` : "ui-zone"} aria-label={label}>
          <Globe aria-hidden />
          <b className="ui-zone-off">{offsetText(value)}</b>
          <span className="ui-zone-city">{placeOf(value, lang)}</span>
        </button>
      }
      label={label}
      placeholder={placeholder}
      text={q}
      onTextChange={setQ}
      groups={[{ items: top.map(item) }, { items: found.map(item) }]}
      onPick={pick}
      onEnter={() => pick(found[0]?.tz || "")}
      align="end"
      className="ui-zonepop"
    />
  );
}
