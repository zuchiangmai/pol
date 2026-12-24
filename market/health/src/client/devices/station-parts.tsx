import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useCallback, useEffect, useRef, useState } from "react";
import { Waiting } from "../parts.tsx";

const t = domain("health");

export const failText = (code: string): string => {
  switch (code) {
    case "busy":
      return t("The device is in use. Try again later.");
    case "upstream":
      return t("The device isn’t available right now. Ask a staff member.");
    case "network":
      return t("Can’t reach the server. Check your connection.");
    case "slow":
      return t("Too many requests. Try again later.");
    case "clock":
      return t("This device’s clock is off. Correct it and try again.");
    case "gone":
      return t("Can’t find this device.");
    case "denied":
      return t("Couldn’t confirm this device’s identity. Reload the page and try again.");
    default:
      return t("Something went wrong. Try again.");
  }
};

export function useOnce(): [boolean, (f: () => Promise<void>) => Promise<void>] {
  const [pending, setPending] = useState(false);
  const working = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const once = useCallback(async (f: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setPending(true);
    try {
      await f();
    } finally {
      working.current = false;
      if (alive.current) setPending(false);
    }
  }, []);
  return [pending, once];
}

export const NotSaved = () => (
  <Waiting title={t("Results received, not saved on this device yet. Trying again…")} note={t("Keep this page open")} />
);

export function Unreadable() {
  return (
    <div className="h-notice" role="alert">
      <p className="h-notice-t">{t("A result arrived, but this device couldn’t read it, so it isn’t saved.")}</p>
      <p className="h-note">{t("Ask the staff for help, or do the test again.")}</p>
    </div>
  );
}

interface Birth {
  year: string;
  month: string;
}

export const NO_BIRTH: Birth = { year: "", month: "" };

export const birthParts = (birth: string | undefined): Birth =>
  birth ? { year: birth.slice(0, 4), month: String(Number(birth.slice(5, 7))) } : NO_BIRTH;

const lastMonth = (year: string, now: number): number => {
  const d = new Date(now);
  return Number(year) === d.getFullYear() ? d.getMonth() + 1 : 12;
};

export function birthFrom({ year, month }: Birth, now: number): string | null {
  if (!/^\d{4}$/.test(year) || !/^\d{1,2}$/.test(month) || Number(month) > lastMonth(year, now)) return null;
  return `${year}-${month.padStart(2, "0")}`;
}

export function BirthFields({ value, onChange, now }: { value: Birth; onChange: (b: Birth) => void; now: number }) {
  const thisYear = new Date(now).getFullYear();
  return (
    <div className="h-birth">
      <label className="h-field">
        <span>{t("Year of birth")}</span>
        <select value={value.year} onChange={(e) => onChange({ ...value, year: e.target.value })}>
          <option value="">{t("Choose")}</option>
          {Array.from({ length: thisYear - 1900 + 1 }, (_, k) => thisYear - k).map((y) => (
            <option key={y} value={String(y)}>
              {y}
            </option>
          ))}
        </select>
      </label>
      <label className="h-field">
        <span>{t("Month of birth")}</span>
        <select value={value.month} onChange={(e) => onChange({ ...value, month: e.target.value })}>
          <option value="">{t("Choose")}</option>
          {Array.from({ length: lastMonth(value.year, now) }, (_, k) => k + 1).map((m) => (
            <option key={m} value={String(m)}>
              {m}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

export function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
  text,
  disabled = false,
}: {
  label: string;
  options: readonly T[];
  value: T | null;
  onChange: (v: T) => void;
  text: (v: T) => string;
  disabled?: boolean;
}) {
  return (
    <fieldset className="h-seg">
      <legend>{label}</legend>
      {options.map((o) => (
        <Button
          key={o}
          variant={value === o ? "primary" : "secondary"}
          aria-pressed={value === o}
          disabled={disabled}
          onClick={() => onChange(o)}
        >
          {text(o)}
        </Button>
      ))}
    </fieldset>
  );
}

const SEXES = ["Male", "Female"] as const;
type Sex = (typeof SEXES)[number];

export const SexField = ({ value, onChange }: { value: Sex | null; onChange: (g: Sex) => void }) => (
  <Choice label={t("Sex")} options={SEXES} value={value} onChange={onChange} text={(g) => (g === "Male" ? t("Male") : t("Female"))} />
);
