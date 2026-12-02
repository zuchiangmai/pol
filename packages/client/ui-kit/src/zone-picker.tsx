import { Globe } from "lucide-react";
import { useMemo, useState } from "react";
import { Combobox, type ComboboxItem } from "./combobox.tsx";
import type { Tone } from "./tone.ts";
import { countryOf } from "./zone-country.ts";
import "@pol/ui-theme/tokens.css";
import "./zone-picker.css";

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

export function allZones(): string[] {
  try {
    return [...new Set([...Intl.supportedValuesOf("timeZone").map(ianaOf), "UTC"])];
  } catch {
    return ["UTC"];
  }
}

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
const shortOff = (m: number) => {
  const a = Math.abs(m);
  return `${m < 0 ? "-" : "+"}${Math.floor(a / 60)}${a % 60 ? `:${two(a % 60)}` : ""}`;
};
const localZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
};
export function zoneSuffix(tz: string, at = Date.now()) {
  const off = offsetText(ianaOf(tz), at);
  return off === gmt(-new Date(at).getTimezoneOffset()) ? "" : ` (${off})`;
}

export const cityOf = (tz: string) => (tz.split("/").pop() || tz).replace(/_/g, " ");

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
export function placeOf(tz: string, lang: string) {
  const c = countryName(tz, lang);
  return c ? `${cityOf(ianaOf(tz))} · ${c}` : cityOf(ianaOf(tz));
}
export const zoneLabel = (tz: string, at = Date.now(), lang = "zh-Hans") => `${offsetText(tz, at)} ${placeOf(tz, lang)}`;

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
  label: string;
  placeholder?: string;
  lang?: string;
  className?: string;
  /** A palette laid over the open list. */
  tone?: Tone | undefined;
};

export function ZonePicker({ value, onChange, label, placeholder, lang = "zh-Hans", className, tone }: ZonePickerProps) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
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
  const here = localZone();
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
      tone={tone}
    />
  );
}
